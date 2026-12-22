import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FilmData, NamedTrackQuery, Provenance, Segment, TrackHead, TrackIndex } from "@homestudio/contract/tracks";
import { LibraryError } from "../src/library";
import { Store } from "../src/store";

/** A throwaway store and library folder with one recording, `devlog/set.mp4`, 20 s long, and hand-written sidecars beside it. */
export const REC = "devlog/set.mp4";

const made = (capability: string): Provenance => ({ capability, module: `${capability}.fake`, implementation: "fake", version: "1.0.0", params: {}, inputs: [], hash: `hash-${capability}`, madeAt: "2026-10-27T00:00:00.000Z" });

/** A curve's channels as bytes, channel-major, as the runner keeps them. */
export function bytesOf(channels: number[][]): Buffer {
  return Buffer.from(channels.flatMap((c) => c.map((v) => Math.round(v * 255))));
}

/** 500 frames at 0.04 s: Laughter is 0.9 at 2–4 s and at 8–8.4 s and 0.5 at 12–16 s; Applause is silent. */
export function laughter(): number[] {
  const out = new Array<number>(500).fill(0);
  for (let f = 50; f < 100; f++) out[f] = 0.9;
  for (let f = 200; f < 210; f++) out[f] = 0.9;
  for (let f = 300; f < 400; f++) out[f] = 0.5;
  return out;
}

export const BITS: Segment[] = [
  { id: "bits-1", label: "bit", start: 1, end: 5, title: "Opener" },
  { id: "bits-2", label: "bit", start: 7, end: 9, title: "Middle" },
  { id: "bits-3", label: "bit", start: 11, end: 17, title: "Closer", tags: ["callback"] },
];
export const SPEAKERS: Segment[] = [
  { id: "speakers-1", label: "S1", start: 0, end: 10 },
  { id: "speakers-2", label: "S2", start: 10, end: 20 },
];
export const PEOPLE: FilmData = {
  fps: 30,
  width: 1920,
  height: 1080,
  parameters: { speakers: { S1: "P1", S2: "P2" } },
  rows: Array.from({ length: 600 }, (_, frame) => ({ frame, regions: { [frame < 300 ? "P1" : "P2"]: [0.1, 0.1, 0.4, 0.8] as [number, number, number, number] } })),
};
const word = (id: string, text: string, start: number, end: number) => ({ id, text, start, end, confidence: null });
export const TRANSCRIPT = {
  file: REC,
  engine: "parakeet",
  model: "fake",
  seconds: 20,
  words: [word("w0", "so", 0.5, 0.8), word("w1", "I", 4, 4.2), word("w2", "said", 9.8, 10.4), word("w3", "no", 12, 12.3), word("w4", "later", 25, 25.5)],
  silences: [],
  quiets: [],
  madeAt: "2026-10-27T00:00:00.000Z",
  speakers: "speakers",
};

/** The saved query a preset ships: Laughter above a bar the owner can drag. */
export const LAUGHS: NamedTrackQuery = {
  id: "q-laughs",
  handle: "laughs",
  label: "Laughs",
  returns: "spans",
  params: { bar: { value: 0.6, min: 0, max: 1, step: 0.01, bar: { op: "channel", track: "sounds", label: "Laughter" } } },
  query: { op: "above", of: { op: "channel", track: "sounds", label: "Laughter" }, on: { param: "bar" } },
};

export interface Fixture {
  store: Store;
  root: string;
  meta: string;
  library: { root: string; read: (rec: string) => Promise<{ seconds: number | null }> };
  /** Writes (or replaces) a body beside the recording. */
  write: (file: string, body: unknown) => Promise<void>;
  /** Writes the index with these heads. */
  index: (tracks: TrackHead[]) => Promise<void>;
}

export const heads = (): TrackHead[] => [
  // A curve head the runner left without hop, start and frames: the reader finds them in the body.
  { id: "sounds", kind: "curve", recording: REC, file: "set.mp4.sounds.u8", labels: ["Laughter", "Applause"], made: made("sounds") } as unknown as TrackHead,
  { id: "bits", kind: "segments", recording: REC, file: "set.mp4.bits.json", labels: ["bit"], made: made("sections") },
  { id: "speakers", kind: "segments", recording: REC, file: "set.mp4.speakers.json", labels: ["S1", "S2"], made: made("speakers") },
  { id: "people", kind: "regions", recording: REC, file: "set.mp4.people.json", labels: ["P1", "P2"], made: made("people") } as unknown as TrackHead,
  { id: "words", kind: "words", recording: REC, file: "set.mp4.transcript.json", labels: [], made: made("words") },
];

/** A store and library folder in a fresh temp folder, with every sidecar of `heads()` written unless `bare`. */
export async function fixture(bare = false): Promise<Fixture> {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-tracks-")));
  const store = new Store(path.join(base, "store"));
  const root = path.join(base, "store", "library");
  const meta = path.join(root, "devlog", ".meta");
  await mkdir(meta, { recursive: true });
  await writeFile(path.join(root, "devlog", "set.mp4"), Buffer.alloc(100, 1));
  const write = (file: string, body: unknown) => writeFile(path.join(meta, file), Buffer.isBuffer(body) ? body : JSON.stringify(body));
  const index = (tracks: TrackHead[]) => write("set.mp4.tracks.json", { recording: REC, seconds: 20, tracks } satisfies TrackIndex);
  const f: Fixture = {
    store,
    root,
    meta,
    library: {
      root,
      read: async (rec) => {
        if (rec !== REC) throw new LibraryError(404, `The library has no recording "${rec}".`);
        return { seconds: 20 };
      },
    },
    write,
    index,
  };
  if (!bare) {
    await write("set.mp4.sounds.u8", bytesOf([laughter(), new Array<number>(500).fill(0)]));
    await write("set.mp4.bits.json", BITS);
    await write("set.mp4.speakers.json", SPEAKERS);
    await write("set.mp4.people.json", PEOPLE);
    await write("set.mp4.transcript.json", TRANSCRIPT);
    await index(heads());
  }
  return f;
}
