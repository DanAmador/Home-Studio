import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { TrackHead, TrackIndex } from "@homestudio/contract/tracks";
import { Compositions } from "../src/compositions/compositions";
import type { Studies } from "../src/compositions/who-said";
import { Library } from "../src/library";
import { ProducerFiles } from "../src/producer-files";
import { Store } from "../src/store";
import { Thumbnails } from "../src/thumbs";
import { until } from "./prep-fixtures";
import { heads, REC } from "./tracks-fixtures";
// @ts-expect-error a .mjs file with no types
import { MARGIN, piecesIn, runsOf, SCORE_PIECE, scoreSpan, stitch } from "../../prep-modules/who-said/pieces.mjs";

/**
 * Who is speaking is worked out once per recording (one-look-fast 782): the module's own run.mjs over a real 200 s film, with a
 * face reader and a Light-ASD that write down what they are asked to study in place of the models, which no test machine has.
 */

const SECONDS = 200;
/** Two people the whole way, and a word every 2 s. */
const PEOPLE = { fps: 30, width: 64, height: 36, parameters: {}, rows: Array.from({ length: SECONDS * 5 }, (_, frame) => ({ frame: frame * 6, regions: { P1: [2, 2, 20, 30], P2: [36, 2, 20, 30] } })) };
const WORDS = Array.from({ length: SECONDS / 2 }, (_, i) => ({ id: `w${i}`, text: `word${i}.`, start: i * 2 + 0.5, end: i * 2 + 0.8, confidence: null }));

/** The face reader: a line a sample, each sample it is asked for written in the log. */
const FACES = (log: string) => `#!${process.execPath}
const fs = require("node:fs");
const q = JSON.parse(fs.readFileSync(0, "utf8"));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ faces: q.samples.map((s) => s.t) }) + "\\n");
for (const s of q.samples) console.log(JSON.stringify({ t: s.t, faces: Object.fromEntries(Object.entries(s.people).map(([p, b]) => [p, [b[0], b[1], 10, 10, 0.1]])) }));
`;
/** Light-ASD: P1 a little ahead of P2 at every frame, once no \`hold\` file is there. */
const ASD = (log: string, hold: string) => `#!${process.execPath}
const fs = require("node:fs");
const q = JSON.parse(fs.readFileSync(process.argv.at(-1), "utf8"));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ scored: q.start, seconds: q.seconds, nice: require("node:os").getPriority() }) + "\\n");
const frames = Math.floor(q.seconds * 25);
const of = (v) => ({ score: Array(frames).fill(v), mouth: Array(frames).fill(0.1), seen: Array(frames).fill(1) });
const done = () => {
  if (fs.existsSync(${JSON.stringify(hold)})) return setTimeout(done, 20);
  fs.writeFileSync(q.out, JSON.stringify({ fps: 25, start: q.start, frames, people: { P1: of(-0.1), P2: of(-0.3) } }));
};
done();
`;

let film: Promise<string> | null = null;
const filmed = () =>
  (film ??= (async () => {
    const file = path.join(await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-pieces-film-"))), "set.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=size=64x36:rate=1:duration=${SECONDS}`, "-f", "lavfi", "-i", `sine=frequency=330:sample_rate=8000:duration=${SECONDS}`, "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-shortest", file]);
    return file;
  })());

const open: Studies[] = [];
afterEach(() => open.splice(0).forEach((s) => s.stop()));

async function stage() {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-pieces-")));
  const store = new Store(path.join(dir, "store"));
  const meta = path.join(dir, "store", "library", "devlog", ".meta");
  await mkdir(meta, { recursive: true });
  await writeFile(path.join(dir, "store", "library", REC), await readFile(await filmed()));
  const write = (file: string, body: unknown) => writeFile(path.join(meta, file), JSON.stringify(body));
  await write("set.mp4.speakers.json", [{ id: "speakers-1", label: "S1", start: 0, end: SECONDS }]);
  await write("set.mp4.people.json", PEOPLE);
  await write("set.mp4.transcript.json", { file: REC, engine: "parakeet", model: "fake", seconds: SECONDS, words: WORDS, silences: [], quiets: [], madeAt: "2026-12-24T00:00:00.000Z", speakers: "speakers" });
  await write("set.mp4.tracks.json", { recording: REC, seconds: SECONDS, tracks: heads().filter((t) => ["speakers", "people", "words"].includes(t.id)) } satisfies TrackIndex);

  const cacheDir = path.join(dir, "cache");
  const [log, hold] = [path.join(dir, "log.jsonl"), path.join(dir, "hold")];
  const modules = path.join(cacheDir, "prep", "_modules", "who-said@1.0.0");
  const models = path.join(cacheDir, "models", "light-asd");
  for (const d of [modules, path.join(models, "venv", "bin"), path.join(models, "repo", "weight")]) await mkdir(d, { recursive: true });
  await writeFile(path.join(models, "repo", "weight", "pretrain_AVA_CVPR.model"), "");
  for (const [file, text] of [[path.join(modules, "faces"), FACES(log)], [path.join(models, "venv", "bin", "python"), ASD(log, hold)]] as const) {
    await writeFile(file, text);
    await chmod(file, 0o755);
  }

  const compositions = new Compositions(store, () => null, new ProducerFiles(store));
  compositions.library = new Library({ store, ffmpeg: "ffmpeg", thumbs: new Thumbnails(path.join(dir, "thumbs"), "ffmpeg"), cacheDir, changed: () => undefined, usedBy: async () => [] });
  await compositions.create({ name: "night", shots: [], width: 1920, height: 1080 });
  await compositions.addRecording("night", REC);
  const state = { busy: true };
  const warned: string[] = [];
  open.push(compositions.whoSaidWith({ agent: null, cacheDir, ffmpeg: "ffmpeg", ffprobe: "ffprobe", busy: () => state.busy, warn: (m) => warned.push(m) }));
  const lines = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []).map((l) => JSON.parse(l) as { faces?: number[]; scored?: number; seconds?: number; nice?: number });
  return {
    compositions,
    state,
    warned,
    modules,
    hold: () => writeFile(hold, ""),
    release: () => rm(hold),
    /** Where each scoring started, in order, and every face sample read. */
    scored: () => lines().filter((l) => l.scored !== undefined),
    faces: () => lines().flatMap((l) => l.faces ?? []),
    track: async (id: string) => {
      const head = (JSON.parse(await readFile(path.join(meta, "set.mp4.tracks.json"), "utf8")) as { tracks: TrackHead[] }).tracks.find((t) => t.id === id);
      return head ? JSON.parse(await readFile(path.join(meta, head.file!), "utf8")) : null;
    },
  };
}

// Each test runs the module several times and waits on the background's clock: room for a machine with other work on it.
describe.skipIf(process.platform === "win32")("a recording is studied once", { timeout: 120_000 }, () => {
  beforeAll(filmed, 60_000);

  it("studies no piece twice for two cuts that overlap, and answers both", async () => {
    const s = await stage();
    // A file an older version left: neither read nor taken away.
    await writeFile(path.join(s.modules, "asd-0123456789abcdef0123.json"), "old");
    const [a, b] = await Promise.all([s.compositions.whoSaid("night", { from: 10, to: 50 }, {}), s.compositions.whoSaid("night", { from: 30, to: 75 }, {})]);
    // 10–50 is in the first minute; 30–75 adds the second, and only the faces the first hadn't read.
    expect(s.scored().map((l) => l.scored).sort()).toEqual([0, 60 - MARGIN]);
    expect(new Set(s.faces()).size).toBe(s.faces().length);
    expect(Math.max(...s.faces())).toBeCloseTo(129.9);
    expect([a.scenes[0]!.people, b.scenes[0]!.people]).toEqual([{ P1: 20 }, { P1: 23 }]);
    // Asked again, and inside what is there: nothing more is studied.
    await s.compositions.whoSaid("night", { from: 41.3, to: 66.6 }, {});
    expect(s.scored()).toHaveLength(2);
    // Both cuts' words, and their faces where they were read.
    expect((await s.track("who-said")).map((w: { start: number }) => w.start)).toEqual(WORDS.filter((w) => w.end > 10 && w.start < 75).map((w) => w.start));
    const rows = (await s.track("faces")).rows as { frame: number }[];
    expect([rows[0]!.frame, rows.at(-1)!.frame]).toEqual([300, 2247]);
    expect(rows.length).toBeGreaterThan(645);
    expect(await readFile(path.join(s.modules, "asd-0123456789abcdef0123.json"), "utf8")).toBe("old");
    expect((await readdir(s.modules)).filter((f) => f.endsWith(".part"))).toEqual([]);
  });

  it("lets an edit to the composition finish while a cut of it is being studied", async () => {
    const s = await stage();
    await s.hold();
    let answered = false;
    const asked = s.compositions.whoSaid("night", { from: 10, to: 50 }, {}).then((r) => ((answered = true), r));
    await until(() => s.scored().length === 1, 60_000, "the scoring to start");
    const edited = await s.compositions.setAbout("night", { title: "Edited meanwhile" });
    expect(edited.title).toBe("Edited meanwhile");
    expect(answered).toBe(false);
    await s.release();
    expect((await asked).scenes[0]!.words).toBe(20);
  });

  it("studies the rest behind the run at low priority, and stops while a render runs", async () => {
    const s = await stage();
    await s.compositions.whoSaid("night", { from: 70, to: 100 }, {});
    // Something is rendering: nothing more is started.
    await new Promise((r) => setTimeout(r, 1300));
    expect(s.scored()).toHaveLength(1);
    await s.hold();
    s.state.busy = false;
    // The minute after the cut first, at a prep's priority.
    await until(() => s.scored().length === 2, 60_000, "the background to start");
    expect(s.scored()[1]).toMatchObject({ scored: 120 - MARGIN, nice: 10 });
    s.state.busy = true;
    await new Promise((r) => setTimeout(r, 1800));
    await s.release();
    await new Promise((r) => setTimeout(r, 300));
    const kept = async () => (await readdir(s.modules)).filter((f) => f.startsWith("asd-piece-")).length;
    expect([s.scored().length, await kept()]).toEqual([2, 1]);
    s.state.busy = false;
    await until(async () => (await kept()) === 4, 60_000, "the rest to be studied");
    // The piece that was stopped is scored again; its faces were kept, so no face is read twice.
    expect(s.scored().slice(1).map((l) => l.scored)).toEqual([120 - MARGIN, 120 - MARGIN, 180 - MARGIN, 0]);
    expect(new Set(s.faces()).size).toBe(s.faces().length);
    expect(s.faces()).toHaveLength(SECONDS * 10);
    // A later cut finds everything there.
    await s.compositions.whoSaid("night", { from: 5, to: 195 }, {});
    expect(s.scored()).toHaveLength(5);
    expect(s.warned).toEqual([]);
  });
});

/** What asd.py wrote for a real stretch (94 frames from 132.27 s of a stand-up set), its first 12 frames. */
const REAL = {
  P1: { score: [-1.028, -1.006, -0.974, -0.542, -0.118, 0.084, 0.128, 0.12, 0.128, 0.148, 0.162, 0.169], mouth: [0.0619, 0.0571, 0.0524, 0.0573, 0.072, 0.0866, 0.0946, 0.1026, 0.0989, 0.0836, 0.0683, 0.0653], seen: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] },
  P3: { score: [-1.724, -1.62, -1.46, -0.776, 0.178, 0.666, 0.83, 0.87, 0.9, 0.92, 0.959, 0.976], mouth: [0.0196, 0.0149, 0.0102, 0.011, 0.0172, 0.0234, 0.0201, 0.0168, 0.0153, 0.0155, 0.0157, 0.0255], seen: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] },
};

describe("the pieces", () => {
  it("are the recording's own, whatever the cut, with whole windows round every frame that is kept", () => {
    expect(piecesIn(10, 50, 60)).toEqual([0]);
    expect(piecesIn(59.99, 120, 60)).toEqual([0, 1]);
    expect(piecesIn(120, 121, 60)).toEqual([2]);
    expect(runsOf([0, 1, 2, 5, 6, 7, 8], 3)).toEqual([[0, 1, 2], [5, 6, 7], [8]]);
    expect(scoreSpan(0)).toEqual({ from: 0, to: 60 + MARGIN });
    expect(scoreSpan(3, 200)).toEqual({ from: 180 - MARGIN, to: 200 });
    // Light-ASD averages windows of 1 to 6 s from where the scoring starts.
    for (const w of [1, 2, 3, 4, 5, 6]) {
      const first = Math.floor(MARGIN / w) * w;
      expect(first, `${w} s windows over the piece's first frame`).toBeLessThan(MARGIN);
      const last = Math.ceil((MARGIN + SCORE_PIECE) / w - 1e-9) * w;
      expect(last).toBeLessThanOrEqual(SCORE_PIECE + 2 * MARGIN);
      expect(last).toBeGreaterThan(MARGIN + SCORE_PIECE);
    }
  });

  it("join Light-ASD's scores at a piece's edge, frame for frame, its margins dropped", () => {
    // The real 12 frames, laid over the edge at 60 s: six in each piece, and the other piece's margin wrong on purpose.
    const from = 60 - 6 / 25;
    const wrong = (v: (typeof REAL)["P1"], good: (i: number) => boolean) => ({ ...v, score: v.score.map((x, i) => (good(i) ? x : 99)) });
    const piece = (good: (i: number) => boolean) => ({ fps: 25, start: from, frames: 12, people: { P1: wrong(REAL.P1, good), P3: wrong(REAL.P3, good) } });
    const whole = stitch([{ n: 0, scored: piece((i) => i < 6) }, { n: 1, scored: piece((i) => i >= 6) }], from, from + 12 / 25);
    expect(whole).toEqual({ fps: 25, start: from, frames: 12, people: REAL });
    // Someone only there outside the cut is nobody in it.
    expect(stitch([{ n: 1, scored: { fps: 25, start: 60, frames: 2, people: { P2: { score: [null, 1], mouth: [0, 0], seen: [0, 1] } } } }], 60, 60.04).people).toEqual({});
  });
});
