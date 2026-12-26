import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, CueElement, ElementTimes, JobsView, RenderRecord } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A text dragged anywhere, also over a cut (editor-by-hand 840): it goes to the clip under its new start and plays on over the
 * cuts after it, in a piece on each clip, and is moved, changed and deleted as one. The clips are plain colours, so whatever
 * else a picture shows is the text.
 */

const LIMIT = 300_000;
const FPS = 30;
/** Red 0 to 4 s, blue to 7, green to 9. */
const CLIPS = { red: 4, blue: 3, green: 2 } as const;
type Colour = keyof typeof CLIPS;
const COLOURS = Object.keys(CLIPS) as Colour[];
const EDIT = "/api/compositions/edit";
const WORDS = "ALL THE WAY ACROSS";
const media = new Map<Colour, Buffer>();
let engine: Engine;
let store: string;

beforeAll(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "homestudio-text-over-cut-"));
  for (const colour of COLOURS) {
    const file = path.join(dir, `${colour}.mp4`);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=${colour}:size=640x360:rate=${FPS}:duration=${CLIPS[colour]}`, "-f", "lavfi", "-i", `sine=frequency=440:duration=${CLIPS[colour]}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file]);
    media.set(colour, await readFile(file));
  }
  await rm(dir, { recursive: true });
}, LIMIT);

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "none", words: [] }) });
  await ok("POST", "/api/compositions", { name: "edit", shots: [], width: 640, height: 360 });
  for (const colour of COLOURS) {
    await ok("POST", `/api/library/recordings?folder=clips&name=${colour}.mp4`, media.get(colour), { "content-type": "video/mp4" });
    await ok("POST", `${EDIT}/recordings`, { recording: `clips/${colour}.mp4` });
  }
  // On red from 1 s, for a second and a half.
  await ok("PUT", `${EDIT}/cues`, { slot: "red", cue: { id: "say", kind: "caption", start: 1, duration: 1.5, text: WORDS, target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null } });
}, LIMIT);

afterEach(async () => {
  vi.unstubAllEnvs();
  await engine.close();
}, LIMIT);

const ok = async <T = CompositionDetail>(method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown, headers?: Record<string, string>) => {
  const res = await engine.app.inject({ method, url, payload: payload as never, headers });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return res.json() as T;
};
const times = (...edits: ElementTimes["edits"]) => ok("PATCH", `${EDIT}/elements/times`, { edits });

/** Every text element there is, in order of time: its clip, when it plays in seconds of the composition, and its words. */
interface Shown {
  slot: string;
  id: string;
  from: number;
  to: number;
  words: string;
  pieceOf?: string;
}
const shown = (d: CompositionDetail): Shown[] =>
  d.shotsInOrder.flatMap((s) =>
    (s.elements as CueElement[]).map((e) => ({
      slot: s.slot,
      id: e.id,
      from: Number((s.start + e.start).toFixed(2)),
      to: Number((s.start + e.start + e.duration).toFixed(2)),
      words: e.words.map((w) => w.text).join(" "),
      ...(e.pieceOf ? { pieceOf: e.pieceOf } : {}),
    })),
  );
const when = (d: CompositionDetail) => shown(d).map((x) => [x.slot, x.from, x.to]);
/** How many texts those are to who edits: the pieces of one count once. */
const texts = (d: CompositionDetail) => new Set(shown(d).map((x) => x.pieceOf ?? `${x.slot}:${x.id}`)).size;

/** The text from 3.2 to 4.7 s: over the cut from red to blue at 4 s. */
async function overTheCut(): Promise<CompositionDetail> {
  const d = await times({ slot: "red", id: "say", start: 3.2 });
  expect(when(d)).toEqual([["red", 3.2, 4], ["blue", 4, 4.7]]);
  expect(texts(d)).toBe(1);
  return d;
}
/** Does one edit and holds that one Undo takes all of it back, and one Redo does it again. */
async function asOneEdit(edit: () => Promise<CompositionDetail>): Promise<CompositionDetail> {
  const before = shown(await ok("GET", EDIT));
  const after = await edit();
  expect(shown(after)).not.toEqual(before);
  expect(shown(await ok("GET", EDIT))).toEqual(shown(after));
  await ok("POST", `${EDIT}/undo`);
  expect(shown(await ok("GET", EDIT))).toEqual(before);
  await ok("POST", `${EDIT}/redo`);
  expect(shown(await ok("GET", EDIT))).toEqual(shown(after));
  return after;
}

/** How much of the picture isn't its plain colour, for every frame of an export. */
function ink(mp4: string): number[] {
  const [w, h] = [320, 180];
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", mp4, "-vf", `scale=${w}:${h},format=rgb24`, "-f", "rawvideo", "-"], { maxBuffer: 1 << 28 });
  const size = w * h * 3;
  return Array.from({ length: raw.length / size }, (_, f) => {
    let sum = 0;
    // The top left corner is never under a text at the bottom.
    for (let i = f * size; i < (f + 1) * size; i++) sum += Math.abs(raw[i]! - raw[f * size + (i % 3)]!);
    return sum / size;
  });
}
async function exported(label: string): Promise<string> {
  await ok("POST", "/api/renders", { composition: "edit", quality: "draft", requestedBy: "ui", formats: ["16x9"], languages: ["en"], label });
  await vi.waitFor(
    async () => {
      const [job] = (await ok<JobsView>("GET", "/api/jobs")).ended.filter((j) => j.kind === "render");
      expect([job?.state, job?.error]).toEqual(["done", null]);
    },
    { timeout: 240_000, interval: 500 },
  );
  const r = (await ok<RenderRecord[]>("GET", "/api/renders?composition=edit")).find((x) => x.label === label)!;
  return path.join(store, "renders/edit", r.format ?? "", r.id, r.file ?? "render.mp4");
}

describe("a text", () => {
  it("moved to another clip and then over a cut is on every frame of its stretch in the export, and on no other", async () => {
    // The HyperFrames CLI's package cache and browser live in the real home.
    vi.stubEnv("HOME", userInfo().homedir);
    const onBlue = await asOneEdit(() => times({ slot: "red", id: "say", start: 5 }));
    expect(when(onBlue)).toEqual([["blue", 5, 6.5]]);
    // Named by where it is now, and back over the cut before its clip.
    const over = await asOneEdit(() => times({ slot: "blue", id: shown(onBlue)[0]!.id, start: -0.8 }));
    expect(when(over)).toEqual([["red", 3.2, 4], ["blue", 4, 4.7]]);
    expect(shown(over).map((x) => x.words)).toEqual([WORDS, WORDS]);

    const frames = ink(await exported("over"));
    expect(frames).toHaveLength(9 * FPS);
    const [from, to] = [3.2 * FPS, 4.7 * FPS];
    const full = Math.max(...frames);
    expect(full).toBeGreaterThan(1);
    frames.forEach((there, f) => {
      const at = `frame ${f}: ${there.toFixed(2)} of ${full.toFixed(2)}`;
      if (f < from - 0.5 || f >= to - 0.5) expect(there, at).toBeLessThan(full * 0.03);
      // It fades in and out at its own ends, over 6 frames, and not at the cut.
      else if (f < from + 6 || f >= to - 6) expect(there, at).toBeGreaterThan(full * 0.03);
      else expect(there, at).toBeGreaterThan(full * 0.6);
    });
  }, LIMIT);

  it("over a cut changes its words, is trimmed and is deleted as one, by either piece, each one Undo", async () => {
    const over = await overTheCut();
    const [first, last] = shown(over) as [Shown, Shown];
    const said = await asOneEdit(() => ok("PATCH", `${EDIT}/elements`, { slot: last.slot, id: last.id, words: [{ part: null, text: "Other words" }] }));
    expect(shown(said).map((x) => x.words)).toEqual(["Other words", "Other words"]);

    // Its end out over the next cut too, its start in, and then short of the cut: one text on one clip again.
    const long = await asOneEdit(() => times({ slot: first.slot, id: first.id, duration: 4.3 }));
    expect(when(long)).toEqual([["red", 3.2, 4], ["blue", 4, 7], ["green", 7, 7.5]]);
    const later = await asOneEdit(() => times({ slot: first.slot, id: first.id, start: 3.6, duration: 3.9 }));
    expect(when(later)).toEqual([["red", 3.6, 4], ["blue", 4, 7], ["green", 7, 7.5]]);
    expect(texts(later)).toBe(1);
    expect(shown(later).map((x) => x.words)).toEqual(Array(3).fill("Other words"));

    const gone = await asOneEdit(() => ok("DELETE", `${EDIT}/elements?slot=blue&id=${encodeURIComponent(shown(later)[1]!.id)}`));
    expect(shown(gone)).toEqual([]);
    await ok("POST", `${EDIT}/undo`);
    const short = await asOneEdit(() => times({ slot: first.slot, id: first.id, duration: 0.3 }));
    expect(when(short)).toEqual([["red", 3.6, 3.9]]);
    expect(shown(short)[0]!.pieceOf).toBeUndefined();
  }, LIMIT);

  it("whose clips another is moved in between is two texts that each keep the words, and one Undo makes it one", async () => {
    await overTheCut();
    const apart = await asOneEdit(() => ok("PUT", `${EDIT}/order`, { slots: ["red", "green", "blue"] }));
    expect(when(apart)).toEqual([["red", 3.2, 4], ["blue", 6, 6.7]]);
    expect(texts(apart)).toBe(2);
    expect(shown(apart).map((x) => x.words)).toEqual([WORDS, WORDS]);
    // Each on its own now: one changed or deleted leaves the other.
    const [one, two] = shown(apart) as [Shown, Shown];
    const said = await ok("PATCH", `${EDIT}/elements`, { slot: two.slot, id: two.id, words: [{ part: null, text: "Mine" }] });
    expect(shown(said).map((x) => x.words)).toEqual([WORDS, "Mine"]);
    const left = await ok("DELETE", `${EDIT}/elements?slot=${one.slot}&id=${encodeURIComponent(one.id)}`);
    expect(shown(left).map((x) => [x.slot, x.words])).toEqual([["blue", "Mine"]]);
  }, LIMIT);

  it("moves with another, each to the clip under its new start, in one edit", async () => {
    await ok("PUT", `${EDIT}/cues`, { slot: "blue", cue: { id: "too", kind: "caption", start: 1, duration: 1, text: "TOO", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "top", mark: null } });
    const both = await asOneEdit(() => times({ slot: "red", id: "say", start: 3.4 }, { slot: "blue", id: "too", start: 3.4 }));
    expect(when(both)).toEqual([["red", 3.4, 4], ["blue", 4, 4.9], ["green", 7.4, 8.4]]);
    expect(texts(both)).toBe(2);
  }, LIMIT);
});
