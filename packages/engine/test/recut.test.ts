import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, Recording } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { recutSpan } from "../src/compositions/recut";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import type { NodeEntry, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A cut cut again from its source (gig-stress-test 332): a stack's cut, made by Make it a composition's placement (cut-bits' before 349), moved a sentence
 * earlier, by its marks and by seconds, every clip moved together; a recording's cut; and the studio's head trim of a stacked
 * cut's scene, which is a recut (audit F2). Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let media: string;

/** Every recording's words (the fake transcriber hears them all alike), in its own seconds: five sentences. */
const WORDS = [
  { id: "w0", text: "One", start: 10, end: 10.3 },
  { id: "w1", text: "two.", start: 10.5, end: 11 },
  { id: "w2", text: "Three", start: 14, end: 14.3 },
  { id: "w3", text: "four", start: 14.5, end: 14.8 },
  { id: "w4", text: "five.", start: 15, end: 15.5 },
  { id: "w5", text: "Six", start: 20, end: 20.3 },
  { id: "w6", text: "seven.", start: 20.5, end: 21 },
  { id: "w7", text: "Eight", start: 25, end: 25.3 },
  { id: "w8", text: "nine.", start: 25.5, end: 26 },
  { id: "w9", text: "Ten.", start: 30, end: 30.5 },
];

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  ff("-f", "lavfi", "-i", "testsrc=size=160x90:rate=30:duration=30", "-f", "lavfi", "-i", "sine=frequency=330:duration=30", "-pix_fmt", "yuv420p", "-shortest", path.join(media, "cam.mp4"));
  ff("-f", "lavfi", "-i", "sine=frequency=440:duration=40", "-ac", "1", path.join(media, "rec.wav"));
  ff("-f", "lavfi", "-i", "sine=frequency=550:duration=30", "-ac", "1", path.join(media, "lapel.wav"));
});

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: WORDS }) });
  for (const file of ["cam.mp4", "rec.wav", "lapel.wav"]) await dropped(file);
});

afterEach(async () => {
  await engine.close();
});

type Method = "GET" | "PUT" | "POST" | "PATCH";
const call = (method: Method, url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const ok = async (method: Method, url: string, payload?: unknown) => {
  const res = await call(method, url, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as CompositionDetail;
};

async function dropped(file: string): Promise<void> {
  const res = await engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=g&name=${file}`, payload: await readFile(path.join(media, file)), headers: { "content-type": "application/octet-stream" } });
  expect(res.statusCode, res.body).toBe(201);
  for (let i = 0; i < 400; i++) {
    const r = (await engine.app.inject({ method: "GET", url: `/api/library/recordings/g/${file}` })).json() as Recording;
    if (r.transcript.state === "done" || r.transcript.state === "failed" || !r.voice) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`${file} was never heard`);
}

/** A stack as Stack makes one: its 0 s is the recorder's 5 s; the camera's and the lapel's own seconds are the stack's. */
async function stacked(): Promise<void> {
  await ok("POST", "/api/compositions", { name: "stack", shots: [], width: 160, height: 90 });
  await ok("POST", "/api/compositions/stack/recordings", { recording: "g/rec.wav", span: { from: 5, to: 35 } });
  const cam = await ok("POST", "/api/compositions/stack/recordings", { recording: "g/cam.mp4" });
  await ok("PATCH", `/api/compositions/stack/audio/clips/${cam.audio.clips.find((k) => k.recording === "g/cam.mp4")!.id}`, { volume: 0 });
  const lapel = await ok("POST", "/api/compositions/stack/recordings", { recording: "g/lapel.wav" });
  await ok("PATCH", "/api/compositions/stack/audio/tracks/2", { label: "lapel", voice: true });
  await ok("PATCH", `/api/compositions/stack/audio/clips/${lapel.audio.clips.find((k) => k.recording === "g/lapel.wav")!.id}`, { track: 2 });
}

/** Mark cuts marks reference 20 to 26.5 s (the stack's 15 to 21.5 s) with its marks, and the range is made a composition (349's Promote), through the engine's own tools. */
async function cutOf(clips?: { recording: string; offset_s: number; drift_ppm: number }[]): Promise<string> {
  const node = BUILTINS.find((n) => n.id === "cut-bits") as NodeEntry;
  const marks = [{ name: "premise", at: 20 }, { name: "punchline", at: 23 }, { name: "laugh", at: 25.5 }];
  const inputs: Record<string, Ref> = {
    bit: { kind: "bit", id: "bits-1", data: { recording: "g/rec.wav", from: 20, to: 26.5, marks, reason: "it lands" } },
    composition: { kind: "composition", id: "stack", data: { recording: "g/rec.wav", ...(clips ? { clips } : {}) } },
  };
  const tool = async (name: string, args: Record<string, unknown>) => {
    const { status, body } = await engine.operations.tools(true).find((t) => t.name === name)!.call(args, "127.0.0.1:80");
    if (status >= 300) throw new Error(`${name} answered ${status}: ${JSON.stringify(body)}`);
    return body;
  };
  const at = { run: "20261101-000000-test-0001", item: "cut@bit:bits-1" };
  node.args(inputs, {}, clips ? at : undefined);
  await node.before!(inputs, {}, tool);
  const cut = ((await node.outputs(null, inputs, tool)) as { cut: Ref }).cut;
  // The run's file is there when its items run: Promote reads Sync's offsets from the item that marked it.
  if (clips) {
    await mkdir(path.join(store, "workflow-runs"), { recursive: true });
    await writeFile(path.join(store, "workflow-runs", `${at.run}.json`), JSON.stringify({ items: [{ id: at.item, inputs: { composition: inputs.composition } }] }));
  }
  return ((await tool("promote_cut", { name: "stack", id: cut.id })) as { composition: string }).composition;
}

/** Each clip's source second where the cut starts: the recorder's in its own seconds, the camera's and the lapel's in the stack's. */
const starts = (d: CompositionDetail) => {
  const at = (rec: string) => d.audio.clips.filter((k) => k.recording === rec).map((k) => Math.round((k.mediaStart + (k.fileFrom ?? 0)) * 1000) / 1000);
  return { rec: at("g/rec.wav"), cam: placedLeaves(d.shotsInOrder).filter((l) => l.recording).map((l) => l.head), camSound: at("g/cam.mp4"), lapel: at("g/lapel.wav"), lengths: [...d.audio.clips.map((k) => k.duration), ...placedLeaves(d.shotsInOrder).filter((l) => l.recording).map((l) => l.seconds)] };
};
const folder = (name: string) => path.join(store, "compositions", name);

describe("a recut of a stack's cut", () => {
  it("starts it a sentence earlier with every clip moved by as much, its captions and their settings kept, and one Undo puts it back", async () => {
    await stacked();
    const name = await cutOf();
    const before = await ok("GET", `/api/compositions/${name}`);
    expect(before.cut!.source).toMatchObject({ source: "stack", kind: "composition", from: 15, to: 21.5 });
    expect(starts(before)).toMatchObject({ rec: [20], cam: [15], camSound: [15], lapel: [15] });
    // The captions as the owner set them: groups whole.
    const index = path.join(folder(name), "index.html");
    await writeFile(index, (await readFile(index, "utf8")).replace('data-track-kind="captions"', 'data-track-kind="captions" data-reveal="groups"'));
    await ok("PATCH", `/api/compositions/${name}`, { title: "Six seven" });
    const kept = await readFile(index, "utf8");

    // "Three four five." starts at the recorder's 14 s, the stack's 9 s: 6 s earlier, for every clip.
    const after = await ok("POST", `/api/compositions/${name}/recut`, { edge: "start", by: "sentence", step: -1 });
    expect(after.name).toBe(name);
    expect(after.title).toBe("Six seven");
    expect(after.cut!.source).toMatchObject({ source: "stack", from: 9, to: 21.5 });
    expect(after.cut!.unit!.reason).toBe("it lands");
    expect(starts(after)).toEqual({ rec: [14], cam: [9], camSound: [9], lapel: [9], lengths: [12.5, 12.5, 12.5, 12.5] });
    expect(after.seconds).toBe(12.5);
    // The lapel on its voice track, the recorder and the lapel fading out, the camera's sound muted.
    expect(after.audio.clips.map((k) => [k.recording, k.track, k.start, k.volume, k.fadeOut])).toEqual([
      ["g/rec.wav", 1, 0, 1, 0.4],
      ["g/cam.mp4", 1, 0, 0, 0],
      ["g/lapel.wav", 2, 0, 1, 0.4],
    ]);
    const html = await readFile(index, "utf8");
    expect(html).toContain('data-reveal="groups"');
    // The new span's first words are captioned.
    expect(await readFile(path.join(folder(name), "compositions", "captions.html"), "utf8")).toContain("Three");
    // One change: one Undo puts back every file.
    const undone = (await ok("POST", `/api/compositions/${name}/undo`)) as unknown as { composition: CompositionDetail };
    expect(undone.composition.cut!.source).toMatchObject({ from: 15, to: 21.5 });
    expect(starts(undone.composition)).toMatchObject({ rec: [20], cam: [15], lapel: [15] });
    expect(await readFile(index, "utf8")).toBe(kept);
  });

  it("carries the caption overrides on the old voice clips' words to the new clips' same words (337)", async () => {
    await stacked();
    const name = await cutOf();
    const before = await ok("GET", `/api/compositions/${name}`);
    const first = before.captions!.groups[0]!.words[0]!;
    await ok("PATCH", `/api/compositions/${name}/captions`, { text: { [first]: "SIX!" } });
    const index = path.join(folder(name), "index.html");
    expect(await readFile(index, "utf8")).toContain(first);
    // A sentence earlier: the voice clips are put on again, under new ids (the lapel's `lapel` is `lapel-2`).
    const after = await ok("POST", `/api/compositions/${name}/recut`, { edge: "start", by: "sentence", step: -1 });
    expect(after.audio.clips.find((k) => k.recording === "g/lapel.wav")!.id).not.toBe(first.split(":")[0]);
    expect(await readFile(index, "utf8")).not.toContain(first);
    expect(after.captions!.groups.map((g) => g.text).join(" ")).toContain("SIX!");
    expect(await readFile(path.join(folder(name), "compositions", "captions.html"), "utf8")).toContain("SIX!");
    // One Undo gives the old clips and the override on them back.
    await ok("POST", `/api/compositions/${name}/undo`);
    expect(await readFile(index, "utf8")).toContain(first);
  });

  it("carries a caption group's translations to the renamed first word, and loses those of a group cut away (405)", async () => {
    await stacked();
    const name = await cutOf();
    await ok("POST", `/api/compositions/${name}/languages`, { language: "es" });
    const voice = async () => ((await call("GET", `/api/compositions/${name}/lines`)).json() as { lines: { src: string; id: string; text: Record<string, string>; kind: string; stale: string[] }[] }).lines.filter((l) => l.kind === "voice");
    const before = await voice();
    for (const g of before) await ok("PUT", `/api/compositions/${name}/lines`, { src: g.src, id: g.id, language: "es", text: `ES ${g.text.en}` });
    const index = path.join(folder(name), "index.html");
    await ok("POST", `/api/compositions/${name}/recut`, { edge: "start", by: "sentence", step: -1 });
    const kept = (await voice()).filter((l) => l.text.es);
    // A group whose first word got a new id (a clip put on again) keeps its Spanish, current; one that now starts at another word has none.
    expect(kept.length).toBeGreaterThan(0);
    for (const l of kept) {
      expect(l.text.es).toBe(`ES ${l.text.en}`);
      expect(l.stale).toEqual([]);
    }
    expect(kept.map((l) => l.id)).not.toContain("lapel:w4");
    expect(await readFile(index, "utf8")).not.toContain("lapel:w4");
  });

  it("moves an edge by the cut's own marks, its tail after its last mark kept, and by seconds", async () => {
    await stacked();
    const name = await cutOf();
    // Its marks, in the stack's seconds: 15, 18 and 20.5; its end is 1 s after its laugh.
    let d = await ok("POST", `/api/compositions/${name}/recut`, { edge: "start", by: "unit", step: 1 });
    expect(d.cut!.source).toMatchObject({ from: 18, to: 21.5 });
    d = await ok("POST", `/api/compositions/${name}/recut`, { edge: "end", by: "unit", step: -1 });
    expect(d.cut!.source).toMatchObject({ from: 18, to: 19 });
    expect(starts(d)).toMatchObject({ rec: [23], cam: [18], lapel: [18] });
    d = await ok("POST", `/api/compositions/${name}/recut`, { from: 10, to: 12 });
    expect(d.cut!.source).toMatchObject({ from: 10, to: 12 });
    expect(starts(d)).toEqual({ rec: [15], cam: [10], camSound: [10], lapel: [10], lengths: [2, 2, 2, 2] });
    // No mark before its first, a step of 0, a span the stack doesn't play, and a composition that isn't a cut.
    expect((await call("POST", `/api/compositions/${name}/recut`, { edge: "start", by: "unit", step: -5 })).statusCode).toBe(409);
    expect((await call("POST", `/api/compositions/${name}/recut`, { edge: "start", by: "word", step: 0 })).statusCode).toBe(400);
    expect((await call("POST", `/api/compositions/${name}/recut`, { from: 40, to: 50 })).statusCode).toBe(400);
    expect((await call("POST", `/api/compositions/${name}/recut`, { from: 1, edge: "start", by: "word", step: 1 })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/stack/recut", { from: 1 })).statusCode).toBe(409);
    // Claude's tool is the route.
    const recut = engine.operations.tools(true).find((t) => t.name === "recut")!;
    expect(recut.readOnly).toBe(false);
    const { status, body } = await recut.call({ name, edge: "end", by: "word", step: 1 }, "127.0.0.1:80");
    expect(status).toBe(200);
    expect((body as CompositionDetail).cut!.source).toMatchObject({ from: 10, to: 15.5 });
  });

  it("places each clip by the stack's Sync offsets and drift from the run that cut it, as cut-bits did", async () => {
    await stacked();
    // The lapel's clock 1000 ppm fast and 0.1 s late: at the cut's middle (the recorder's 23.25 s) it plays its (23.25 - 5 - 0.1) / 1.001 s.
    const clips = [{ recording: "g/rec.wav", offset_s: 0, drift_ppm: 0 }, { recording: "g/cam.mp4", offset_s: 5, drift_ppm: 0 }, { recording: "g/lapel.wav", offset_s: 5.1, drift_ppm: 1000 }];
    const name = await cutOf(clips);
    const cut = await ok("GET", `/api/compositions/${name}`);
    await mkdir(path.join(store, "workflow-runs"), { recursive: true });
    await writeFile(path.join(store, "workflow-runs", `${cut.cut!.source.run}.json`), JSON.stringify({ items: [{ id: cut.cut!.source.item, inputs: { composition: { kind: "composition", id: "stack", data: { recording: "g/rec.wav", clips } } } }] }));
    const lapelAt = (from: number, to: number) => {
      const middle = (from + to) / 2 + 5;
      return Math.round(((middle - 5.1) / 1.001 - (to - from) / 2) * 1000) / 1000;
    };
    expect(starts(cut).lapel[0]).toBeCloseTo(lapelAt(15, 21.5), 2);
    const d = await ok("POST", `/api/compositions/${name}/recut`, { edge: "start", by: "sentence", step: -1 });
    expect(starts(d)).toMatchObject({ rec: [14], cam: [9] });
    expect(starts(d).lapel[0]).toBeCloseTo(lapelAt(9, 21.5), 2);
  });

  it("keeps its look: the title card before it, the end card after it and the tag over its footage", async () => {
    await stacked();
    const name = await cutOf();
    await call("PUT", "/api/brands/night-owls", { name: "Night Owls", colours: { background: "#F07B83", title: "#FFE51A", shadow: "#E9418C", text: "#FFFFFF" }, fonts: { display: "Lilita One" } });
    await ok("POST", `/api/compositions/${name}/look`, { brand: "night-owls", title: "Six seven", performer: "Sam" });
    const dressed = await ok("GET", `/api/compositions/${name}`);
    const title = dressed.shotsInOrder[0]!;
    expect(dressed.shotsInOrder.map((s) => s.slot)).toEqual([title.slot, "cam", "look-end"]);
    const d = await ok("POST", `/api/compositions/${name}/recut`, { edge: "start", by: "sentence", step: -1 });
    expect(d.shotsInOrder.map((s) => [s.slot, s.seconds])).toEqual([[title.slot, title.seconds], ["cam", 12.5], ["look-end", dressed.shotsInOrder[2]!.seconds]]);
    expect(starts(d)).toMatchObject({ rec: [14], cam: [9], lapel: [9] });
    expect(d.audio.clips.map((k) => k.start)).toEqual([title.seconds, title.seconds, title.seconds]);
    expect(d.shotsInOrder[1]!.overlays?.map((o) => o.block)).toEqual(dressed.shotsInOrder[1]!.overlays?.map((o) => o.block));
    expect(d.shotsInOrder[1]!.overlays?.length).toBe(1);
  });

  it("is what the studio's head trim of its scene does, so the sound moves with the picture (audit F2)", async () => {
    await stacked();
    const name = await cutOf();
    const slot = (await ok("GET", `/api/compositions/${name}`)).shotsInOrder[0]!.slot;
    const d = await ok("PUT", `/api/compositions/${name}/scenes/${slot}/head`, { head: 10 });
    expect(d.cut!.source).toMatchObject({ from: 10, to: 21.5 });
    expect(starts(d)).toEqual({ rec: [15], cam: [10], camSound: [10], lapel: [10], lengths: [11.5, 11.5, 11.5, 11.5] });
    // The same scene slot, so what names it holds.
    expect(d.shotsInOrder[0]!.slot).toBe(slot);
  });
});

describe("a recut of a recording's cut", () => {
  it("cuts its scene and its voice again, from where it plays now, and keeps its name and meta", async () => {
    await ok("POST", "/api/compositions", { name: "solo", shots: [], width: 160, height: 90, meta: { source: JSON.stringify({ source: "g/cam.mp4", kind: "recording", from: 14, to: 22 }), channel: "night" } });
    await ok("POST", "/api/compositions/solo/recordings", { recording: "g/cam.mp4", span: { from: 14, to: 22 }, slot: "the bit" });
    // A hook trim started it later, at 15 s.
    const slot = (await ok("GET", "/api/compositions/solo")).shotsInOrder[0]!.slot;
    await ok("PUT", `/api/compositions/solo/scenes/${slot}/head`, { head: 15 });
    // From the sentence before "Six seven." (14 s, "Three four five.") stepping on: from 15 s, the next sentence is at 20 s.
    const d = await ok("POST", "/api/compositions/solo/recut", { edge: "start", by: "sentence", step: 1 });
    expect(d.cut!.source).toMatchObject({ source: "g/cam.mp4", kind: "recording", from: 20, to: 22 });
    expect(d.meta.channel).toBe("night");
    expect(d.shotsInOrder.map((s) => [s.slot, s.head, s.seconds])).toEqual([[slot, 20, 2]]);
    expect(d.audio.clips.map((k) => [k.start, k.duration, Math.round((k.mediaStart + (k.fileFrom ?? 0)) * 1000) / 1000])).toEqual([[0, 2, 20]]);
    // Its end a word later: "seven." ends at 21 s, so after "Eight" (25 to 25.3 s), up to "nine." at 25.5 s.
    const e = await ok("POST", "/api/compositions/solo/recut", { edge: "end", by: "word", step: 1 });
    expect(e.cut!.source).toMatchObject({ from: 20, to: 25.5 });
  });

  it("is what a head trim and the hook-trim node do, so its voice moves with its picture and meta:source says the new start (336 N1)", async () => {
    await ok("POST", "/api/compositions", { name: "solo", shots: [], width: 160, height: 90, meta: { source: JSON.stringify({ source: "g/cam.mp4", kind: "recording", from: 14, to: 22 }) } });
    await ok("POST", "/api/compositions/solo/recordings", { recording: "g/cam.mp4", span: { from: 14, to: 22 }, slot: "the bit" });
    const slot = (await ok("GET", "/api/compositions/solo")).shotsInOrder[0]!.slot;
    const voice = (d: CompositionDetail) => d.audio.clips.map((k) => [k.start, k.duration, Math.round((k.mediaStart + (k.fileFrom ?? 0)) * 1000) / 1000]);
    // The hook-trim node, as a run sends it: the pick's start 15.5 s.
    const hook = BUILTINS.find((n) => n.id === "hook-trim") as NodeEntry;
    const args = hook.args({ composition: { kind: "composition", id: "solo", data: { slot, start: 15.5 } } } as never, {}, undefined) as { name: string; slot: string; head: number };
    const tool = engine.operations.tools(true).find((t) => t.name === hook.tool)!;
    const { status, body } = await tool.call(args, "127.0.0.1:80");
    expect(status).toBe(200);
    const d = body as CompositionDetail;
    expect(d.cut!.source).toMatchObject({ from: 15.5, to: 22 });
    expect(d.shotsInOrder.map((s) => [s.slot, s.head, s.seconds])).toEqual([[slot, 15.5, 6.5]]);
    expect(voice(d)).toEqual([[0, 6.5, 15.5]]);
    // Run again at the same start (a cut already started there): nothing changes, no edit.
    const edits = (await readFile(path.join(folder("solo"), "edits.jsonl"), "utf8").catch(() => "")).split("\n").length;
    expect(voice((await tool.call(args, "127.0.0.1:80")).body as CompositionDetail)).toEqual([[0, 6.5, 15.5]]);
    expect((await readFile(path.join(folder("solo"), "edits.jsonl"), "utf8").catch(() => "")).split("\n").length).toBe(edits);
  });

  it("trims a head of a composition that isn't a cut with the recording's own voice, the picture and sound together", async () => {
    await ok("POST", "/api/compositions", { name: "plain", shots: [], width: 160, height: 90 });
    await ok("POST", "/api/compositions/plain/recordings", { recording: "g/cam.mp4", span: { from: 14, to: 22 } });
    const slot = (await ok("GET", "/api/compositions/plain")).shotsInOrder[0]!.slot;
    const d = await ok("PUT", `/api/compositions/plain/scenes/${slot}/head`, { head: 15 });
    expect(d.cut).toBeUndefined();
    expect(d.shotsInOrder.map((s) => [s.head, s.seconds])).toEqual([[15, 7]]);
    expect(d.audio.clips.map((k) => Math.round((k.mediaStart + (k.fileFrom ?? 0)) * 1000) / 1000)).toEqual([15]);
  });
});

describe("planning a recut's span", () => {
  const words = WORDS;
  it("steps a start by words and sentences, and an end to a word's end and a breath, never into the next word", () => {
    expect(recutSpan({ edge: "start", by: "word", step: -2 }, { from: 20, to: 26 }, words, [])).toEqual({ from: 14.5, to: 26 });
    expect(recutSpan({ edge: "start", by: "sentence", step: -2 }, { from: 20, to: 26 }, words, [])).toEqual({ from: 10, to: 26 });
    expect(recutSpan({ edge: "end", by: "sentence", step: -1 }, { from: 10, to: 26.4 }, words, [])).toEqual({ from: 10, to: 21.5 });
    expect(recutSpan({ edge: "end", by: "word", step: 1 }, { from: 10, to: 14.9 }, words, [])).toEqual({ from: 10, to: 16 });
    expect(recutSpan({ from: 3 }, { from: 10, to: 26 }, words, [])).toEqual({ from: 3, to: 26 });
    expect(() => recutSpan({ edge: "end", by: "sentence", step: 3 }, { from: 10, to: 26.4 }, words, [])).toThrow(/no sentence after/);
  });
});
