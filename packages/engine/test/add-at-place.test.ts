import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, Transcript } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Library recordings put in at a place (editor-by-hand 828): between two clips, in a row above or on a sound row, whole or a
 * part of each, under the names the page sends, as one change; and all of them or none.
 */

const LIMIT = 120_000;
const EDIT = "/api/compositions/edit";
const WORDS = [["One", 0.4, 0.7], ["two", 1.2, 1.5]].map(([text, start, end], i) => ({ id: `w${i}`, text: text as string, start: start as number, end: end as number }));
let engine: Engine;
let store: string;
/** What the transcriber waits for before it answers. */
let hearing: Promise<void> | undefined;
const media = new Map<string, Buffer>();

beforeAll(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "homestudio-add-"));
  const make = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  for (const [file, seconds] of [["first.mp4", 3], ["second.mp4", 4], ["third.mp4", 2], ["long.mp4", 12]] as const) {
    make("-f", "lavfi", "-i", `color=c=green:size=160x90:rate=30:duration=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, file));
  }
  make("-f", "lavfi", "-i", "color=c=red:size=160x90:rate=30:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", path.join(dir, "silent.mp4"));
  make("-f", "lavfi", "-i", "sine=frequency=110:duration=5", "-ac", "1", path.join(dir, "music.wav"));
  for (const file of await readdir(dir)) media.set(file, await readFile(path.join(dir, file)));
  await rm(dir, { recursive: true });
}, LIMIT);

beforeEach(async () => {
  hearing = undefined;
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => (await hearing, { model: "none", words: WORDS }) });
  await ok("POST", "/api/compositions", { name: "edit", shots: [], width: 160, height: 90 });
  for (const [file, bytes] of media) await ok("POST", `/api/library/recordings?folder=clips&name=${file}`, bytes, { "content-type": file.endsWith("wav") ? "audio/wav" : "video/mp4" });
  for (const file of ["first.mp4", "second.mp4"]) await ok("POST", `${EDIT}/recordings`, { recording: `clips/${file}` });
  // Their words are heard in the background: once they are kept, only an edit writes there.
  await vi.waitFor(() => { for (const f of ["first", "second"]) expect(existsSync(file(`audio/${f}.m4a.transcript.json`))).toBe(true); }, 30_000);
}, LIMIT);

afterEach(() => engine.close(), LIMIT);

const send = (method: "GET" | "PUT" | "POST" | "PATCH", url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const ok = async <T = CompositionDetail>(...call: Parameters<typeof send>) => {
  const res = await send(...call);
  expect(res.statusCode, `${call[0]} ${call[1]}: ${res.body}`).toBeLessThan(300);
  return res.json() as T;
};
const read = () => ok("GET", EDIT);
const add = (body: unknown) => ok("POST", `${EDIT}/recordings`, body);
const undo = async () => (await ok<{ composition: CompositionDetail }>("POST", `${EDIT}/undo`)).composition;
const file = (name: string) => path.join(store, "compositions/edit", name);
const kept = async () => ({ files: await Promise.all(["index.html", "composition.json"].map((f) => readFile(file(f), "utf8"))), scenes: (await readdir(file("compositions"))).sort(), sounds: (await readdir(file("audio"))).sort() });

const spans = (d: CompositionDetail) => d.shotsInOrder.map((s) => [s.slot, s.start, s.seconds]);
const voice = (d: CompositionDetail, slot: string) => d.audio.clips.find((c) => c.clip === slot)!;
const sound = (d: CompositionDetail, id: string) => d.audio.clips.find((c) => c.id === id)!;

describe("recordings put in at a place", () => {
  it("go between two clips with their sound, move the later clip along, and one Undo takes both back", async () => {
    const [was, before] = [await read(), await kept()];
    const d = await add({ after: "first", recordings: [{ recording: "clips/third.mp4", as: "red", sound: "red-voice" }, { recording: "clips/long.mp4", span: { from: 6, to: 8 }, as: "blue", sound: "blue-voice" }] });
    expect(spans(d)).toEqual([["first", 0, 3], ["red", 3, 2], ["blue", 5, 2], ["second", 7, 4]]);
    expect(d.shotsInOrder[2]).toMatchObject({ head: 6, recording: "clips/long.mp4" });
    expect(voice(d, "red")).toMatchObject({ id: "red-voice", start: 3, duration: 2, recording: "clips/third.mp4" });
    // Its sound is a file from 4 s of the recording, two before the part.
    expect(voice(d, "blue")).toMatchObject({ id: "blue-voice", start: 5, duration: 2, mediaStart: 2, recording: "clips/long.mp4" });
    expect(voice(d, "second").start).toBe(7);
    for (const slot of ["red", "blue"]) expect(existsSync(file(`compositions/${slot}.html`))).toBe(true);

    const back = await undo();
    expect(back.shotsInOrder).toEqual(was.shotsInOrder);
    expect(back.audio.clips).toEqual(was.audio.clips);
    const after = await kept();
    expect([after.files, after.scenes]).toEqual([before.files, before.scenes]);
  }, LIMIT);

  it("go in a row above, a part of one with its sound, and leave the main row as it was", async () => {
    const was = await read();
    const d = await add({ start: 2.5, recordings: [{ recording: "clips/long.mp4", span: { from: 1, to: 4 }, as: "over", sound: "over-voice" }] });
    expect(spans(d)).toEqual(spans(was));
    expect(d.above).toMatchObject([{ slot: "over", start: 2.5, seconds: 3, head: 1, row: 1 }]);
    expect(voice(d, "over")).toMatchObject({ id: "over-voice", start: 2.5, duration: 3, mediaStart: 1, recording: "clips/long.mp4" });
    // The next there finds the row taken and goes over it.
    const next = await add({ start: 3, recordings: [{ recording: "clips/silent.mp4" }] });
    expect(next.above!.find((s) => s.slot === "silent")).toMatchObject({ start: 3, row: 2 });
    expect(voice(next, "silent")).toBeUndefined();
    await undo();
    expect((await undo()).above ?? []).toEqual([]);
  }, LIMIT);

  it("go on a sound row as their sound alone, linked to no clip, and not over another sound", async () => {
    const was = await read();
    const d = await add({ start: 1, track: 3, recordings: [{ recording: "clips/music.wav", sound: "bed" }, { recording: "clips/long.mp4", span: { from: 5, to: 7 }, sound: "said" }] });
    expect(spans(d)).toEqual(spans(was));
    expect(sound(d, "bed")).toMatchObject({ start: 1, duration: 5, track: 3, clip: null });
    expect(sound(d, "said")).toMatchObject({ start: 6, duration: 2, track: 3, clip: null });
    const before = await kept();
    const res = await send("POST", `${EDIT}/recordings`, { start: 7, track: 3, recordings: [{ recording: "clips/third.mp4" }] });
    expect(res.statusCode).toBe(409);
    expect(res.body).toContain("clips/third.mp4");
    expect(await kept()).toEqual(before);
  }, LIMIT);

  it("bring the words the library heard of the part", async () => {
    await ok("POST", "/api/library/recordings/clips/long.mp4/transcript");
    const d = await add({ before: "first", recordings: [{ recording: "clips/long.mp4", span: { from: 0, to: 3 }, as: "talk", sound: "talk-voice" }] });
    const words = JSON.parse(await readFile(file(`audio/${voice(d, "talk").file}.transcript.json`), "utf8")) as Transcript;
    expect(words.words.map((w) => w.text)).toEqual(["One", "two"]);
  }, LIMIT);

  it("get their words once the library has heard them, when put in while it still does", async () => {
    let heard = () => {};
    hearing = new Promise((done) => (heard = done));
    await ok("POST", "/api/library/recordings?folder=clips&name=late.mp4", media.get("third.mp4"), { "content-type": "video/mp4" });
    const d = await add({ before: "second", recordings: [{ recording: "clips/late.mp4", as: "late", sound: "late-voice" }] });
    const words = file(`audio/${voice(d, "late").file}.transcript.json`);
    expect(existsSync(words)).toBe(false);
    heard();
    await vi.waitFor(async () => expect((JSON.parse(await readFile(words, "utf8")) as Transcript).words.map((w) => w.text)).toEqual(["One", "two"]), 30_000);
  }, LIMIT);

  it("go in all or none: with one that is missing nothing changes and it is named", async () => {
    const before = await kept();
    const refused = async (body: object, status: number, ...says: string[]) => {
      const res = await send("POST", `${EDIT}/recordings`, body);
      expect(res.statusCode, res.body).toBe(status);
      for (const s of says) expect(res.body).toContain(s);
      expect(await kept()).toEqual(before);
    };
    const [third, gone] = [{ recording: "clips/third.mp4" }, { recording: "clips/gone.mp4" }];
    await refused({ after: "first", recordings: [third, gone] }, 404, "clips/gone.mp4");
    await refused({ start: 1, recordings: [third, gone] }, 404, "clips/gone.mp4");
    await refused({ start: 20, track: 3, recordings: [third, gone] }, 404, "clips/gone.mp4");
    await refused({ recordings: [third, { recording: "clips/long.mp4", span: { from: 3, to: 40 } }] }, 400, "clips/long.mp4");
    await refused({ recordings: [third, { recording: "clips/long.mp4", as: "second" }] }, 409, "clips/long.mp4", "second");
    await refused({ recordings: [third, { recording: "clips/music.wav" }] }, 400, "clips/music.wav");
    await refused({ start: 20, track: 3, recordings: [third, { recording: "clips/silent.mp4" }] }, 400, "clips/silent.mp4");
    await refused({ before: "nothing-there", recordings: [third] }, 404, "nothing-there");
    await refused({ before: "first", start: 1, recordings: [third] }, 400);
    await refused({ ...third, recordings: [third] }, 400);
    await refused({ before: "first" }, 400);
  }, LIMIT);

  it("go in by Claude's tool at a place, and at the end without one", async () => {
    const tool = engine.operations.tools(true).find((t) => t.name === "add_recording")!;
    const call = async (args: object) => {
      const { status, body } = await tool.call({ name: "edit", ...args }, "localhost:80");
      expect(status, JSON.stringify(body)).toBe(201);
    };
    await call({ recording: "clips/third.mp4", before: "second", slot: "Look here" });
    await call({ recording: "clips/third.mp4" });
    await call({ recordings: [{ recording: "clips/third.mp4" }, { recording: "clips/silent.mp4" }], after: "first" });
    const slots = (await read()).shotsInOrder.map((s) => [s.slot, s.recording]);
    expect(slots.map(([, r]) => r)).toEqual(["first", "third", "silent", "third", "second", "third"].map((f) => `clips/${f}.mp4`));
    expect(slots[3]![0]).toBe("look-here");
    expect(new Set(slots.map(([s]) => s)).size).toBe(6);
  }, LIMIT);
});
