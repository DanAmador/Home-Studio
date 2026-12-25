import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, RenderRecord } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { decode } from "../src/compositions/audio";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Linked sound (editor-by-hand 820): a recording's voice is linked to its clip (`data-hs-clip`),
 * and older edits without the attribute are adopted once by matching. Move, reorder, trim start,
 * trim end, and delete take linked sound along while music and lapel mics stay put. Range cuts
 * re-link each piece to the clip it lies under, pins to a clip's own linked sound are dropped so
 * `settle` doesn't undo the edit, and exports reflect the edited sound.
 */

let engine: Engine;
let store: string;
let mediaDir: string;
const mediaBytes = new Map<string, Buffer>();

const WORDS = [
  { id: "w0", text: "One", start: 0.4, end: 0.7 },
  { id: "w1", text: "two", start: 1.0, end: 1.3 },
  { id: "w2", text: "three", start: 2.0, end: 2.3 },
];

beforeAll(async () => {
  mediaDir = await mkdtemp(path.join(tmpdir(), "homestudio-linked-sound-"));
  const clips: [string, string, number, number][] = [
    ["first.mp4", "red", 3, 220],
    ["second.mp4", "green", 4, 440],
    ["third.mp4", "blue", 5, 880],
  ];
  for (const [file, color, dur, freq] of clips) {
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", `color=c=${color}:size=160x90:rate=30:duration=${dur}`,
      "-f", "lavfi", "-i", `sine=frequency=${freq}:duration=${dur}`,
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      path.join(mediaDir, file),
    ]);
  }
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=10", "-ac", "1", path.join(mediaDir, "lapel.wav")]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=110:duration=10", "-ac", "1", path.join(mediaDir, "music.wav")]);
  for (const file of ["first.mp4", "second.mp4", "third.mp4", "lapel.wav", "music.wav"]) {
    mediaBytes.set(file, await readFile(path.join(mediaDir, file)));
  }
}, 60_000);

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig(
    { port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] },
    made.project,
    { HOMESTUDIO_FFMPEG: "ffmpeg" },
  );
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({
    config,
    adapters: { fake: { create: () => fake } },
    commitOf: async () => null,
    transcriber: async () => ({ model: "none", words: WORDS }),
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown, headers?: Record<string, string>) =>
  engine.app.inject({ method, url, payload: payload as never, headers });

const ok = async <T = CompositionDetail>(method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown, headers?: Record<string, string>) => {
  const res = await call(method, url, payload, headers);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
};

/** Seeds an empty composition with the given library recordings, plus optional lapel mic and music track on A2. */
async function seed(name: string, recordings: string[], opts?: { lapel?: boolean; music?: boolean }): Promise<CompositionDetail> {
  const toUpload = [...recordings, ...(opts?.lapel ? ["lapel.wav"] : [])];
  for (const r of toUpload) {
    const type = r.endsWith(".wav") ? "audio/wav" : "video/mp4";
    await ok("POST", `/api/library/recordings?folder=clips&name=${encodeURIComponent(r)}`, mediaBytes.get(r)!, { "content-type": type });
  }
  let d = await ok("POST", "/api/compositions", { name, shots: [], width: 160, height: 90 });
  for (const r of recordings) d = await ok("POST", `/api/compositions/${name}/recordings`, { recording: `clips/${r}` });
  if (opts?.lapel) d = await ok("POST", `/api/compositions/${name}/recordings`, { recording: "clips/lapel.wav" });
  if (opts?.music) {
    d = await ok("POST", `/api/compositions/${name}/audio/files?name=music.wav&track=2&start=0`, mediaBytes.get("music.wav")!, { "content-type": "audio/wav" });
  }
  return d;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const pictures = (d: CompositionDetail) => placedLeaves(d.shotsInOrder).map((s) => `${s.slot} ${r1(s.start)}-${r1(s.start + s.seconds)}`);
const sounds = (d: CompositionDetail) => d.audio.clips.filter((c) => c.clip).map((c) => `${c.clip} ${r1(c.start)}-${r1(c.start + c.duration)}`);
const soundOfClip = (d: CompositionDetail, clip: string) => d.audio.clips.find((c) => c.clip === clip);
const soundOfFile = (d: CompositionDetail, file: string) => d.audio.clips.find((c) => c.file === file);

/** Goertzel power at `freq` Hz in `samples` sampled at `rate` Hz. */
function tonePower(samples: Float32Array, rate: number, freq: number): number {
  const n = samples.length;
  const w = (2 * Math.PI * freq) / rate;
  const coeff = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const s0 = samples[i]! + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return (s1 * s1 + s2 * s2 - coeff * s1 * s2) / (n * n);
}

describe("linked sound follows its clip", () => {
  it("keeps picture and sound together through move, reorder, trim end, trim start and delete while music and a lapel mic stay", async () => {
    const start = await seed("edit", ["first.mp4", "second.mp4", "third.mp4"], { lapel: true, music: true });
    expect(pictures(start)).toEqual(["first 0-3", "second 3-7", "third 7-12"]);
    expect(sounds(start)).toEqual(["first 0-3", "second 3-7", "third 7-12"]);
    const lapelDur = soundOfFile(start, "lapel.m4a")!.duration;
    expect(soundOfFile(start, "lapel.m4a")).toMatchObject({ start: 0, clip: null });
    expect(soundOfFile(start, "music.wav")).toMatchObject({ start: 0, clip: null });

    // Move first after second.
    const moved = await ok("POST", "/api/compositions/edit/shots/first/move", { to: 1 });
    expect(pictures(moved)).toEqual(["second 0-4", "first 4-7", "third 7-12"]);
    expect(sounds(moved)).toEqual(["second 0-4", "first 4-7", "third 7-12"]);
    expect(soundOfFile(moved, "lapel.m4a")).toMatchObject({ start: 0, duration: lapelDur });
    expect(soundOfFile(moved, "music.wav")).toMatchObject({ start: 0, duration: 10 });

    // Reorder whole row.
    const reordered = await ok("PUT", "/api/compositions/edit/order", { slots: ["third", "first", "second"] });
    expect(pictures(reordered)).toEqual(["third 0-5", "first 5-8", "second 8-12"]);
    expect(sounds(reordered)).toEqual(["third 0-5", "first 5-8", "second 8-12"]);
    expect(soundOfFile(reordered, "lapel.m4a")).toMatchObject({ start: 0, duration: lapelDur });
    expect(soundOfFile(reordered, "music.wav")).toMatchObject({ start: 0, duration: 10 });

    // Trim end of third from 5 s to 3 s.
    const endTrimmed = await ok("PUT", "/api/compositions/edit/scenes/third/length", { seconds: 3 });
    expect(pictures(endTrimmed)).toEqual(["third 0-3", "first 3-6", "second 6-10"]);
    expect(sounds(endTrimmed)).toEqual(["third 0-3", "first 3-6", "second 6-10"]);
    expect(soundOfFile(endTrimmed, "lapel.m4a")).toMatchObject({ start: 0, duration: lapelDur });
    expect(soundOfFile(endTrimmed, "music.wav")).toMatchObject({ start: 0, duration: 10 });

    // Trim start (head) of third to 1 s: only third's linked sound trims, later linked sounds shift, lapel and music stay.
    const headTrimmed = await ok("PUT", "/api/compositions/edit/scenes/third/head", { head: 1 });
    expect(pictures(headTrimmed)).toEqual(["third 0-2", "first 2-5", "second 5-9"]);
    expect(sounds(headTrimmed)).toEqual(["third 0-2", "first 2-5", "second 5-9"]);
    expect(soundOfClip(headTrimmed, "third")!.mediaStart).toBeCloseTo(1, 2);
    expect(soundOfFile(headTrimmed, "lapel.m4a")).toMatchObject({ start: 0, duration: lapelDur, mediaStart: 0 });
    expect(soundOfFile(headTrimmed, "music.wav")).toMatchObject({ start: 0, duration: 10, mediaStart: 0 });

    // Let head back out to 0 s.
    const headOut = await ok("PUT", "/api/compositions/edit/scenes/third/head", { head: 0 });
    expect(pictures(headOut)).toEqual(["third 0-3", "first 3-6", "second 6-10"]);
    expect(sounds(headOut)).toEqual(["third 0-3", "first 3-6", "second 6-10"]);
    expect(soundOfClip(headOut, "third")!.mediaStart).toBeCloseTo(0, 2);
    expect(soundOfFile(headOut, "lapel.m4a")).toMatchObject({ start: 0, duration: lapelDur, mediaStart: 0 });

    // Delete first: its sound goes, second's sound follows, lapel and music stay.
    const deleted = await ok("DELETE", "/api/compositions/edit/shots/first");
    expect(pictures(deleted)).toEqual(["third 0-3", "second 3-7"]);
    expect(sounds(deleted)).toEqual(["third 0-3", "second 3-7"]);
    expect(soundOfClip(deleted, "first")).toBeUndefined();
    expect(soundOfFile(deleted, "lapel.m4a")).toMatchObject({ start: 0, duration: lapelDur });
    expect(soundOfFile(deleted, "music.wav")).toMatchObject({ start: 0, duration: 10 });
  });

  it("takes every clip's sound when moving or deleting a group", async () => {
    await seed("grouped", ["first.mp4", "second.mp4", "third.mp4"], { music: true });
    const g = await ok("POST", "/api/compositions/grouped/scenes/group", { slots: ["first", "second"] });
    const groupSlot = g.shotsInOrder[0]!.slot;

    const moved = await ok("POST", `/api/compositions/grouped/shots/${groupSlot}/move`, { to: 1 });
    expect(pictures(moved)).toEqual(["third 0-5", "first 5-8", "second 8-12"]);
    expect(sounds(moved)).toEqual(["third 0-5", "first 5-8", "second 8-12"]);
    expect(soundOfFile(moved, "music.wav")).toMatchObject({ start: 0 });

    const deleted = await ok("DELETE", `/api/compositions/grouped/shots/${groupSlot}`);
    expect(pictures(deleted)).toEqual(["third 0-5"]);
    expect(sounds(deleted)).toEqual(["third 0-5"]);
    expect(soundOfClip(deleted, "first")).toBeUndefined();
    expect(soundOfClip(deleted, "second")).toBeUndefined();
    expect(soundOfFile(deleted, "music.wav")).toMatchObject({ start: 0 });
  });

  it("adopts an older edit without data-hs-clip once on its first change while leaving music and lapel mics unlinked", async () => {
    await seed("legacy", ["first.mp4", "second.mp4"], { lapel: true, music: true });
    const index = path.join(store, "compositions", "legacy", "index.html");
    const stripped = (await readFile(index, "utf8")).replace(/ data-hs-clip="[^"]*"/g, "");
    await writeFile(index, stripped);

    const moved = await ok("POST", "/api/compositions/legacy/shots/first/move", { to: 1 });
    expect(pictures(moved)).toEqual(["second 0-4", "first 4-7"]);
    expect(sounds(moved)).toEqual(["second 0-4", "first 4-7"]);
    expect(soundOfClip(moved, "first")!.clip).toBe("first");
    expect(soundOfClip(moved, "second")!.clip).toBe("second");
    expect(soundOfFile(moved, "lapel.m4a")).toMatchObject({ start: 0, clip: null });
    expect(soundOfFile(moved, "music.wav")).toMatchObject({ start: 0, clip: null });
    // Adopted once: unlinked sounds now carry data-hs-clip="" so they are never adopted later.
    expect(await readFile(index, "utf8")).toContain('data-hs-clip=""');

    const trimmed = await ok("PUT", "/api/compositions/legacy/scenes/second/length", { seconds: 2.5 });
    expect(pictures(trimmed)).toEqual(["second 0-2.5", "first 2.5-5.5"]);
    expect(sounds(trimmed)).toEqual(["second 0-2.5", "first 2.5-5.5"]);
    expect(soundOfFile(trimmed, "lapel.m4a")!.start).toBe(0);
    expect(soundOfFile(trimmed, "music.wav")!.start).toBe(0);
  });

  it("drops a clip's pin to a word of its own linked sound so settle does not reset the clip's length", async () => {
    const seeded = await seed("pinned", ["first.mp4", "second.mp4"]);
    const secondAudio = soundOfClip(seeded, "second")!;
    // Put a transcript beside second.m4a so second can be pinned to a word of its own sound.
    const transcript = { file: secondAudio.file, model: "none", seconds: 4, words: WORDS, silences: [], quiets: [] };
    await writeFile(path.join(store, "compositions", "pinned", "audio", `${secondAudio.file}.transcript.json`), JSON.stringify(transcript));
    const pinned = await ok("PUT", "/api/compositions/pinned/anchors", { slot: "second", word: `${secondAudio.id}:w0` });
    expect(pinned.shotsInOrder.find((s) => s.slot === "second")!.anchor).toBeTruthy();

    // Trim first's end to 2 s: without dropping second's pin to its own word, settle would pull first's length back.
    const trimmed = await ok("PUT", "/api/compositions/pinned/scenes/first/length", { seconds: 2 });
    expect(trimmed.shotsInOrder[0]!.seconds).toBe(2);
    expect(trimmed.shotsInOrder[1]!.start).toBe(2);
    expect(soundOfClip(trimmed, "first")!.duration).toBeCloseTo(2, 1);
    expect(soundOfClip(trimmed, "second")!.start).toBeCloseTo(1.6, 1);
    expect(trimmed.shotsInOrder.find((s) => s.slot === "second")!.anchor).toBeUndefined();
  });

  it("deletes a linked sound even after it was moved by hand by two frames", async () => {
    const seeded = await seed("offset", ["first.mp4", "second.mp4"]);
    const secondAudio = soundOfClip(seeded, "second")!;
    const twoFrames = Math.round((2 / 30) * 1000) / 1000;
    const shifted = await ok("PATCH", `/api/compositions/offset/audio/clips/${secondAudio.id}`, { start: 3 + twoFrames });
    expect(soundOfClip(shifted, "second")).toMatchObject({ start: 3 + twoFrames, clip: "second" });

    const deleted = await ok("DELETE", "/api/compositions/offset/shots/second");
    expect(pictures(deleted)).toEqual(["first 0-3"]);
    expect(sounds(deleted)).toEqual(["first 0-3"]);
    expect(soundOfClip(deleted, "second")).toBeUndefined();
  });

  it("re-links pieces after a range cut through the middle of a clip so deleting the first half keeps the second half with its sound", async () => {
    await seed("middle", ["second.mp4", "third.mp4"]);
    const cut = await ok("POST", "/api/compositions/middle/range/cut", { start: 1, end: 2 });
    expect(pictures(cut)).toEqual(["second 0-1", "second-2 1-3", "third 3-8"]);
    expect(soundOfClip(cut, "second")).toMatchObject({ start: 0, clip: "second" });
    expect(soundOfClip(cut, "second-2")).toMatchObject({ start: 1, clip: "second-2" });
    expect(soundOfClip(cut, "third")).toMatchObject({ start: 3, clip: "third" });

    const deleted = await ok("DELETE", "/api/compositions/middle/shots/second");
    expect(pictures(deleted)).toEqual(["second-2 0-2", "third 2-7"]);
    expect(sounds(deleted)).toEqual(["second-2 0-2", "third 2-7"]);
    expect(soundOfClip(deleted, "second")).toBeUndefined();
    expect(soundOfClip(deleted, "second-2")).toMatchObject({ start: 0, clip: "second-2" });
    expect(soundOfClip(deleted, "second-2")!.mediaStart).toBeCloseTo(2, 1);
  });

  /** A text on `slot`, as the page adds one. */
  const text = (name: string, slot: string, id: string) =>
    ok("PUT", `/api/compositions/${name}/cues`, { slot, cue: { id, kind: "caption", start: 0.5, duration: 1, text: id, target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null } });
  const texts = (d: CompositionDetail) => placedLeaves(d.shotsInOrder).flatMap((s) => s.elements.map((e) => `${s.slot} ${e.id}`));
  const tool = async (name: string, args: Record<string, unknown>) => {
    const { status, body } = await engine.operations.tools(true).find((t) => t.name === name)!.call(args, "localhost:80");
    expect(status, JSON.stringify(body)).toBeLessThan(300);
  };
  const read = (name: string) => ok("GET", `/api/compositions/${name}`);

  it("deletes two clips, a music clip and a text together and brings them all back with one Undo", async () => {
    await seed("mixed", ["first.mp4", "second.mp4", "third.mp4"], { music: true });
    await text("mixed", "first", "going");
    await text("mixed", "third", "gone");
    const before = await text("mixed", "third", "stays");
    const music = soundOfFile(before, "music.wav")!.id;

    // The first clip's own text and its own sound are named too: they go with it, once.
    const deleted = await ok("POST", "/api/compositions/mixed/delete", {
      slots: ["first", "second"],
      sounds: [music, soundOfClip(before, "first")!.id],
      texts: [{ slot: "third", id: "gone" }, { slot: "first", id: "going" }],
    });
    expect(pictures(deleted)).toEqual(["third 0-5"]);
    expect(sounds(deleted)).toEqual(["third 0-5"]);
    expect(deleted.audio.clips).toHaveLength(1);
    expect(texts(deleted)).toEqual(["third stays"]);

    await ok("POST", "/api/compositions/mixed/undo");
    const undone = await read("mixed");
    expect(pictures(undone)).toEqual(pictures(before));
    expect(undone.audio.clips).toEqual(before.audio.clips);
    expect(texts(undone)).toEqual(texts(before));

    // Claude's tool is the same delete.
    await tool("delete_items", { name: "mixed", slots: ["first", "second"], sounds: [music], texts: [{ slot: "third", id: "gone" }] });
    const again = await read("mixed");
    expect(pictures(again)).toEqual(["third 0-5"]);
    expect(texts(again)).toEqual(["third stays"]);
  });

  it("refuses a delete naming one thing that isn't there, or every clip, and changes nothing", async () => {
    await seed("refused", ["first.mp4", "second.mp4"], { music: true });
    const before = await text("refused", "second", "words");
    const music = soundOfFile(before, "music.wav")!.id;
    const index = path.join(store, "compositions", "refused", "index.html");
    const html = await readFile(index, "utf8");
    const all = { slots: ["first"], sounds: [music], texts: [{ slot: "second", id: "words" }] };
    for (const [wrong, status] of [
      [{ ...all, slots: ["first", "nope"] }, 404],
      [{ ...all, sounds: [music, "nope"] }, 404],
      [{ ...all, texts: [...all.texts, { slot: "second", id: "nope" }] }, 404],
      [{ ...all, slots: ["first", "second"] }, 409],
      [{}, 400],
    ] as const) {
      expect((await call("POST", "/api/compositions/refused/delete", wrong)).statusCode).toBe(status);
      const now = await read("refused");
      expect(await readFile(index, "utf8")).toBe(html);
      expect(pictures(now)).toEqual(pictures(before));
      expect(texts(now)).toEqual(texts(before));
    }
  });

  it("deletes a group with a clip inside it named as well, and the last clips of a group with the group", async () => {
    await seed("holder", ["first.mp4", "second.mp4", "third.mp4"]);
    const holder = (await ok("POST", "/api/compositions/holder/scenes/group", { slots: ["first", "second"] })).shotsInOrder[0]!.slot;
    for (const slots of [[holder, "first"], ["first", holder], ["first", "second"]]) {
      const deleted = await ok("POST", "/api/compositions/holder/delete", { slots });
      expect(deleted.shotsInOrder.map((s) => s.slot)).toEqual(["third"]);
      expect(sounds(deleted)).toEqual(["third 0-5"]);
      await ok("POST", "/api/compositions/holder/undo");
    }
  });

  // An older edit's sounds have no link written yet: unlinking one is that edit's first change.
  for (const older of [false, true]) {
    it(`keeps an unlinked sound when its clip goes, and moves it again once linked${older ? ", on an older edit" : ""}`, async () => {
      const name = older ? "older" : "loose";
      const seeded = await seed(name, ["first.mp4", "second.mp4", "third.mp4"]);
      const id = soundOfClip(seeded, "second")!.id;
      if (older) {
        const index = path.join(store, "compositions", name, "index.html");
        await writeFile(index, (await readFile(index, "utf8")).replace(/ data-hs-clip="[^"]*"/g, ""));
      }
      const byId = (d: CompositionDetail) => d.audio.clips.find((c) => c.id === id);

      // Unlinked where it lies, still in step with its picture: nothing matches it again.
      const unlinked = await ok("DELETE", `/api/compositions/${name}/audio/clips/${id}/link`);
      expect(byId(unlinked)).toMatchObject({ start: 3, duration: byId(seeded)!.duration, clip: null });
      expect(sounds(unlinked)).toEqual(["first 0-3", "third 7-12"]);

      const trimmed = await ok("PUT", `/api/compositions/${name}/scenes/third/length`, { seconds: 4 });
      expect(byId(trimmed)).toMatchObject({ start: 3, clip: null });
      const deleted = await ok("DELETE", `/api/compositions/${name}/shots/second`);
      expect(pictures(deleted)).toEqual(["first 0-3", "third 3-7"]);
      expect(byId(deleted)).toMatchObject({ start: 3, duration: byId(seeded)!.duration, clip: null });

      // Its clip back, linked again: where it is, then with its clip.
      await ok("POST", `/api/compositions/${name}/undo`);
      const linked = await ok("PUT", `/api/compositions/${name}/audio/clips/${id}/link`, { clip: "second" });
      expect(byId(linked)).toMatchObject({ start: 3, clip: "second" });
      const moved = await ok("POST", `/api/compositions/${name}/shots/second/move`, { to: 0 });
      expect(pictures(moved)).toEqual(["second 0-4", "first 4-7", "third 7-11"]);
      expect(byId(moved)).toMatchObject({ start: 0, clip: "second" });
    });
  }

  it("links and unlinks through Claude's tools, and refuses a clip or a sound that isn't there or a group", async () => {
    const seeded = await seed("tools", ["first.mp4", "second.mp4"], { music: true });
    const music = soundOfFile(seeded, "music.wav")!.id;
    await tool("link_sound", { name: "tools", id: music, clip: "second" });
    expect(soundOfFile(await read("tools"), "music.wav")).toMatchObject({ start: 0, clip: "second" });
    await tool("unlink_sound", { name: "tools", id: music });
    expect(soundOfFile(await read("tools"), "music.wav")).toMatchObject({ start: 0, clip: null });
    const link = async (id: string, clip: string) => (await call("PUT", `/api/compositions/tools/audio/clips/${id}/link`, { clip })).statusCode;
    expect(await link(music, "nope")).toBe(404);
    expect(await link("nope", "second")).toBe(404);
    const holder = (await ok("POST", "/api/compositions/tools/scenes/group", { slots: ["first", "second"] })).shotsInOrder[0]!.slot;
    expect(await link(music, holder)).toBe(409);
  });

  it("exports an edit whose first clip was deleted and has the second clip's 440 Hz tone at the start", async () => {
    // The suite gives each file its own HOME; HyperFrames CLI's cache and browser live in the real one.
    vi.stubEnv("HOME", userInfo().homedir);
    await seed("exported", ["first.mp4", "second.mp4"]);
    await ok("DELETE", "/api/compositions/exported/shots/first");

    await ok("POST", "/api/renders", { composition: "exported", quality: "draft", requestedBy: "ui" });
    await vi.waitFor(
      async () => {
        const list = await ok<RenderRecord[]>("GET", "/api/renders?composition=exported");
        expect(list.length).toBeGreaterThan(0);
      },
      { timeout: 180_000, interval: 1000 },
    );
    const [render] = await ok<RenderRecord[]>("GET", "/api/renders?composition=exported");
    const mp4 = path.join(store, "renders", "exported", render!.format ?? "", render!.id, render!.file ?? "render.mp4");
    const samples = await decode("ffmpeg", mp4, 8000, 0.2, 0.8);
    const p440 = tonePower(samples, 8000, 440);
    const p220 = tonePower(samples, 8000, 220);
    expect(p440).toBeGreaterThan(0.01);
    expect(p440).toBeGreaterThan(p220 * 20);
  }, 240_000);
});
