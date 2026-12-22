import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, CutRangeAnswer, Recording, RenderJob, SourceCuts } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import type { Renderer } from "../src/renders";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A cut is pinned to words of its file (546): twenty words two seconds apart, `w<n>` at `2n+1` s. Taking words out of the show moves every cut after them with it. Needs ffmpeg on PATH.
 * (Setup as ranges.test.ts.) A source's cuts as ranges (gig-stress-test 348): added by a person or by Claude's tool (each saying what made it), its edges moved by
 * the source's sentences, its state set, removed, each one change of the source that Undo and Redo take back; rendered straight from
 * the source in its own shape, labelled with its name, the render listed under it, and stale once its edges move. Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let media: string;

/** The source's words, in its seconds (the recording plays from 0): two sentences. */
const WORDS = Array.from({ length: 20 }, (_, n) => ({ id: `w${n}`, text: `word${n}`, start: 2 * n + 1, end: 2 * n + 1.3 }));

const renderer: Renderer = {
  version: "0.0.0",
  render: async (_folder, _entry, output) => {
    await writeFile(output, "mp4");
  },
};

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=30:duration=40", "-f", "lavfi", "-i", "sine=frequency=440:duration=40", "-pix_fmt", "yuv420p", "-shortest", path.join(media, "rec.mp4")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: WORDS }), renderer });
  const res = await engine.app.inject({ method: "POST", url: "/api/library/recordings?folder=g&name=rec.mp4", payload: await readFile(path.join(media, "rec.mp4")), headers: { "content-type": "application/octet-stream" } });
  expect(res.statusCode, res.body).toBe(201);
  for (let i = 0; i < 400; i++) {
    const r = (await engine.app.inject({ method: "GET", url: "/api/library/recordings/g/rec.mp4" })).json() as Recording;
    if (r.transcript.state === "done" || r.transcript.state === "failed") break;
    await later(25);
  }
  await ok("POST", "/api/compositions", { name: "src", shots: [], width: 160, height: 90 });
  await ok("POST", "/api/compositions/src/recordings", { recording: "g/rec.mp4" });
  // Its words placed (they are heard after the clip lands).
  for (let i = 0; i < 400 && !(await words()); i++) await later(25);
});

afterEach(async () => {
  await engine.close();
});

type Method = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";
const call = (method: Method, url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
async function ok<T = CompositionDetail>(method: Method, url: string, payload?: unknown): Promise<T> {
  const res = await call(method, url, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
}
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const words = async () => ((await ok<{ voices: { words: unknown[] }[] }>("GET", "/api/compositions/src/timeline")).voices.some((v) => v.words.length > 0));
const cuts = () => ok<SourceCuts>("GET", "/api/compositions/src/cuts");
const tool = async (name: string, args: Record<string, unknown>) => engine.operations.tools(true).find((t) => t.name === name)!.call(args, "127.0.0.1:80");
const log = async () => (await readFile(path.join(store, "compositions", "src", "edits.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { label: string; kind: string });


const voice = async () => (await ok<CompositionDetail>("GET", "/api/compositions/src")).audio.clips.find((c) => c.recording === "g/rec.mp4")!.id;
const takeOut = async (from: string, to: string) => ok("POST", `/api/compositions/src/audio/clips/${await voice()}/cut`, { from, to });
/** Where the show plays a word now: its start and end in the show's seconds. */
const placed = async (id: string) => {
  const w = (await ok<{ voices: { words: { id: string; start: number; end: number }[] }[] }>("GET", "/api/compositions/src/timeline")).voices.flatMap((v) => v.words).find((x) => x.id.endsWith(`:${id}`) || x.id === id)!;
  return { start: w.start, end: w.end };
};
const raw = async () => JSON.parse(await readFile(path.join(store, "compositions", "src", "cuts.json"), "utf8")) as { version: number; ranges: { id: string; name: string; file?: string; from: { t: number; pin?: string }; to: { t: number; pin?: string }; edited?: { by: string } }[] };

describe("a cut is pinned to its words", () => {
  it("keeps three cuts on their own words when ten seconds before the second are taken out", async () => {
    const add = (name: string, a: string, b: string) => ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name, fromPin: a, toPin: b });
    await add("A", "w3", "w4");
    await add("B", "w10", "w11");
    await add("C", "w16", "w17");
    expect((await cuts()).ranges.map((r) => [r.name, r.from, r.to, r.fromPin, r.toPin])).toEqual([["A", 7, 9.3, "w3", "w4"], ["B", 21, 23.3, "w10", "w11"], ["C", 33, 35.3, "w16", "w17"]]);
    expect((await raw()).ranges[0]).toMatchObject({ file: "g/rec.mp4", from: { t: 7, pin: "w3" }, to: { t: 9.3, pin: "w4" } });
    await takeOut("w5", "w9");
    const after = (await cuts()).ranges;
    for (const [i, [a, b]] of [["w3", "w4"], ["w10", "w11"], ["w16", "w17"]].entries()) {
      expect(after[i]!.from, after[i]!.name).toBeCloseTo((await placed(a!)).start, 1);
      expect(after[i]!.to, after[i]!.name).toBeCloseTo((await placed(b!)).end, 1);
      expect(after[i]).toMatchObject({ fromPin: a, toPin: b });
    }
    // The ten seconds went out of the show: the later cuts moved up by them, the first stayed.
    expect([after[0]!.from, Math.round(21 - after[1]!.from), Math.round(33 - after[2]!.from)]).toEqual([7, 10, 10]);
    // None of them had an edge in what went, so none is marked edited.
    expect(after.map((r) => r.edited)).toEqual([undefined, undefined, undefined]);
    await ok("POST", "/api/compositions/src/undo");
    expect((await cuts()).ranges.map((r) => r.from)).toEqual([7, 21, 33]);
  });

  it("moves an edge whose word was taken out to the next word that stays, and marks the cut edited", async () => {
    await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name: "D", fromPin: "w6", toPin: "w12" });
    await takeOut("w5", "w9");
    const [d] = (await cuts()).ranges;
    expect(d!.from).toBeCloseTo((await placed("w10")).start, 1);
    expect(d!.to).toBeCloseTo((await placed("w12")).end, 1);
    expect(d!.edited).toMatchObject({ by: "person" });
  });

  it("takes an edge by the word it sits on, on add and on the edges route", async () => {
    const { range } = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { fromPin: "w10", to: 30 });
    expect(range).toMatchObject({ from: 21, to: 30, fromPin: "w10" });
    const moved = await ok<CutRangeAnswer>("POST", `/api/compositions/src/cuts/ranges/${range!.id}/edges`, { fromPin: "w8", toPin: "w12" });
    expect(moved.range).toMatchObject({ from: 17, to: 25.3, fromPin: "w8", toPin: "w12" });
    expect((await call("POST", "/api/compositions/src/cuts/ranges", { fromPin: "w99", toPin: "w100" })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/src/cuts/ranges", { name: "no ends" })).statusCode).toBe(400);
  });

  it("reads a version 1 cuts.json as it was, writes nothing for the read, and keeps its cuts on their words through the first word cut", async () => {
    const file = path.join(store, "compositions", "src", "cuts.json");
    const madeBy = { by: "person", at: "2026-11-01T10:00:00.000Z" };
    const text = JSON.stringify({ version: 1, ranges: [{ id: "ra", name: "Old A", from: 7, to: 9.3, state: "proposed", madeBy }, { id: "rb", name: "Old B", from: 21, to: 23.3, state: "approved", madeBy }] });
    await writeFile(file, text);
    const listed = (await cuts()).ranges;
    expect(listed.map((r) => [r.name, r.from, r.to, r.state, r.fromPin, r.toPin, r.file])).toEqual([["Old A", 7, 9.3, "proposed", "w3", "w4", "g/rec.mp4"], ["Old B", 21, 23.3, "approved", "w10", "w11", "g/rec.mp4"]]);
    expect(await readFile(file, "utf8")).toBe(text);
    await takeOut("w5", "w9");
    expect((await raw()).version).toBe(2);
    const after = (await cuts()).ranges;
    expect(after[0]!.from).toBeCloseTo((await placed("w3")).start, 1);
    expect(after[1]!.from).toBeCloseTo((await placed("w10")).start, 1);
    expect(Math.round(21 - after[1]!.from)).toBe(10);
  });
  it("a word corrected while looking at one cut reads corrected in the show and in a second cut over it, and one Undo takes it back (534)", async () => {
    const add = (name: string, a: string, b: string) => ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name, fromPin: a, toPin: b });
    await add("A", "w3", "w6");
    await add("B", "w5", "w8");
    // What the studio held to a cut lists: the show's words whose time falls in the cut's stretch.
    const inCut = async (name: string) => {
      const r = (await cuts()).ranges.find((x) => x.name === name)!;
      const all = (await ok<{ voices: { words: { id: string; text: string; start: number; end: number }[] }[] }>("GET", "/api/compositions/src/timeline")).voices.flatMap((v) => v.words);
      return all.filter((w) => w.end > r.from && w.start < r.to).map((w) => w.text);
    };
    const showText = async () => (await ok<{ voices: { words: { text: string }[] }[] }>("GET", "/api/compositions/src/timeline")).voices.flatMap((v) => v.words.map((w) => w.text));
    expect(await inCut("A")).toEqual(["word3", "word4", "word5", "word6"]);
    // Corrected from inside cut A: the engine's word edit on the show, as the Script tab's Correct sends it.
    const voice0 = (await ok<{ voices: { file: string; words: { id: string; text: string }[] }[] }>("GET", "/api/compositions/src/timeline")).voices.find((v) => v.words.some((w) => w.text === "word5"))!;
    const [file, id] = [voice0.file, voice0.words.find((w) => w.text === "word5")!.id.split(":").pop()!];
    const edited = await ok("PATCH", `/api/compositions/src/audio/files/${encodeURIComponent(file)}/transcript/words/${id}`, { text: "fixed" });
    expect(edited).toBeTruthy();
    expect(await inCut("A")).toEqual(["word3", "word4", "fixed", "word6"]);
    expect(await inCut("B")).toEqual(["fixed", "word6", "word7", "word8"]);
    expect(await showText()).toContain("fixed");
    expect(await showText()).not.toContain("word5");
    await ok("POST", "/api/compositions/src/undo");
    expect(await showText()).toContain("word5");
    expect(await showText()).not.toContain("fixed");
    expect(await inCut("A")).toEqual(["word3", "word4", "word5", "word6"]);
    expect(await inCut("B")).toEqual(["word5", "word6", "word7", "word8"]);
  });
});
