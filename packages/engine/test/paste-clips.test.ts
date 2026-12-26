import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AudioClip, CompositionDetail, CompositionShot, CueElement } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Copies of clips, sounds and texts pasted together (editor-by-hand 825): each clip with its trim, speed, text, look and
 * sound, under the names the page sends, as one change; and a recording's clip pasted into another composition.
 */

const LIMIT = 120_000;
const EDIT = "/api/compositions/edit";
let engine: Engine;
let store: string;
const media = new Map<string, Buffer>();

beforeAll(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "homestudio-paste-"));
  const make = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  for (const [file, seconds] of [["first.mp4", 3], ["second.mp4", 4], ["third.mp4", 2]] as const) {
    make("-f", "lavfi", "-i", `color=c=green:size=160x90:rate=30:duration=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, file));
  }
  make("-f", "lavfi", "-i", "sine=frequency=110:duration=5", "-ac", "1", path.join(dir, "music.wav"));
  for (const file of ["first.mp4", "second.mp4", "third.mp4", "music.wav"]) media.set(file, await readFile(path.join(dir, file)));
  await rm(dir, { recursive: true });
}, LIMIT);

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "none", words: [{ id: "w0", text: "One", start: 0.4, end: 0.7 }, { id: "w1", text: "two", start: 1.2, end: 1.5 }] }) });
  await ok("POST", "/api/compositions", { name: "edit", shots: [], width: 160, height: 90 });
  for (const file of ["first.mp4", "second.mp4", "third.mp4"]) {
    await ok("POST", `/api/library/recordings?folder=clips&name=${file}`, media.get(file), { "content-type": "video/mp4" });
    await ok("POST", `${EDIT}/recordings`, { recording: `clips/${file}` });
  }
}, LIMIT);

afterEach(() => engine.close(), LIMIT);

const send = (method: "GET" | "PUT" | "POST" | "PATCH", url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const ok = async <T = CompositionDetail>(...call: Parameters<typeof send>) => {
  const res = await send(...call);
  expect(res.statusCode, `${call[0]} ${call[1]}: ${res.body}`).toBeLessThan(300);
  return res.json() as T;
};
const read = (name = "edit") => ok("GET", `/api/compositions/${name}`);
const file = (name: string, of = "edit") => path.join(store, "compositions", of, name);
const caption = (id: string, start: number, duration: number) => ({ id, kind: "caption", start, duration, text: `Says ${id}`, target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null });

const spans = (d: CompositionDetail) => d.shotsInOrder.map((s) => [s.slot, s.start, s.seconds]);
const shot = (d: CompositionDetail, slot: string) => d.shotsInOrder.find((s) => s.slot === slot)!;
const sound = (d: CompositionDetail, id: string) => d.audio.clips.find((c) => c.id === id)!;
const voice = (d: CompositionDetail, slot: string) => d.audio.clips.find((c) => c.clip === slot)!;
/** What a clip plays and shows, whatever it is called and wherever it is. */
const plays = (s: CompositionShot) => ({ seconds: s.seconds, head: s.head, rate: s.rate, recording: s.recording, texts: s.elements.map(says) });
const says = (e: CueElement) => ({ kind: e.kind, start: e.start, duration: e.duration, words: e.words, props: e.props });
/** What a sound plays and how loud, from where in its clip. */
const hears = (c: AudioClip, from: number) => ({ file: c.file, at: Math.round((c.start - from) * 1000) / 1000, duration: c.duration, mediaStart: c.mediaStart, rate: c.rate, volume: c.volume, fadeIn: c.fadeIn, fadeOut: c.fadeOut, track: c.track, recording: c.recording });

/** The first clip trimmed at both ends with a text and a look of its own, the second at 2x with its sound turned down, and music under them. */
async function worked(): Promise<{ was: CompositionDetail; music: string }> {
  await ok("PUT", `${EDIT}/scenes/first/head`, { head: 0.5 });
  await ok("PUT", `${EDIT}/scenes/first/length`, { seconds: 2 });
  await ok("PUT", `${EDIT}/scenes/first/copy`, { title: "Green" });
  await ok("PUT", `${EDIT}/cues`, { slot: "first", cue: caption("hello", 0.4, 1) });
  await ok("PUT", `${EDIT}/cues`, { slot: "third", cue: caption("alone", 0.2, 0.8) });
  const fast = await ok("PUT", `${EDIT}/scenes/second/speed`, { rate: 2 });
  await ok("PATCH", `${EDIT}/audio/clips/${voice(fast, "second").id}`, { volume: 0.5, fadeIn: 0.2 });
  const added = await ok("POST", `${EDIT}/audio/files?name=music.wav&track=2&start=0`, media.get("music.wav"), { "content-type": "audio/wav" });
  const music = added.audio.clips.find((c) => c.file === "music.wav")!.id;
  const was = await ok("PATCH", `${EDIT}/audio/clips/${music}`, { volume: 0.3, fadeOut: 1, duration: 2 });
  expect(spans(was)).toEqual([["first", 0, 2], ["second", 2, 2], ["third", 4, 2]]);
  return { was, music };
}

const mixed = (was: CompositionDetail, music: string) => ({
  after: "first",
  clips: [{ slot: "first", as: "first-again", names: { [voice(was, "first").id]: "first-again-voice" } }, { slot: "second", as: "second-again", names: { [voice(was, "second").id]: "second-again-voice" } }],
  sounds: [{ id: music, as: "music-again", start: 6 }],
  texts: [{ slot: "third", id: "alone", as: "alone-again", start: 6.5 }],
});

describe("a paste", () => {
  it("puts two clips, a music clip and a text in with everything they have, moves the later clips along, and one Undo takes it back", async () => {
    const { was, music } = await worked();
    const files = await Promise.all(["index.html", "composition.json", "compositions/second.html"].map((f) => readFile(file(f), "utf8")));
    const d = await ok("POST", `${EDIT}/paste`, mixed(was, music));

    expect(spans(d)).toEqual([["first", 0, 2], ["first-again", 2, 2], ["second-again", 4, 2], ["second", 6, 2], ["third", 8, 2]]);
    for (const slot of ["first", "second"]) {
      const copy = shot(d, `${slot}-again`);
      expect(plays(copy)).toEqual(plays(shot(was, slot)));
      expect(voice(d, copy.slot).id).toBe(`${slot}-again-voice`);
      expect(hears(voice(d, copy.slot), copy.start)).toEqual(hears(voice(was, slot), shot(was, slot).start));
    }
    expect(plays(shot(d, "first-again")).texts).toMatchObject([{ start: 0.4, duration: 1 }]);
    expect(await readFile(file("index.html"), "utf8")).toMatch(/<div(?=[^>]*data-clip-title="Green")[^>]* id="first-again"/);
    expect({ ...hears(sound(d, "music-again"), 6), track: 2 }).toEqual(hears(sound(was, music), 0));
    expect(sound(d, "music-again").clip).toBeNull();
    const text = shot(d, "second").elements.find((e) => e.id === "alone-again")!;
    expect({ ...says(text), start: 0.2 }).toEqual(says(shot(was, "third").elements[0]!));
    expect(text.start).toBeCloseTo(0.5, 3);
    // The clips after them went along with their own sounds; the music that was there stayed.
    for (const slot of ["second", "third"]) expect(voice(d, slot).start - shot(d, slot).start).toBeCloseTo(voice(was, slot).start - shot(was, slot).start, 3);
    expect(sound(d, music).start).toBe(0);
    // A copy is a clip of its own: its text and its end change by themselves.
    const changed = await ok("PUT", `${EDIT}/scenes/first-again/length`, { seconds: 1 });
    expect(shot(changed, "first").seconds).toBe(2);
    await ok("POST", `${EDIT}/undo`);

    const { composition: back } = await ok<{ composition: CompositionDetail }>("POST", `${EDIT}/undo`);
    expect(back.shotsInOrder).toEqual(was.shotsInOrder);
    expect(back.audio.clips).toEqual(was.audio.clips);
    expect(await Promise.all(["index.html", "composition.json", "compositions/second.html"].map((f) => readFile(file(f), "utf8")))).toEqual(files);
    expect(existsSync(file("compositions/first-again.html"))).toBe(false);
  }, LIMIT);

  it("is the same by Claude's tool, in front of a clip and under free names", async () => {
    const { was } = await worked();
    const { status, body } = await engine.operations.tools(true).find((t) => t.name === "paste_items")!.call({ name: "edit", before: "third", clips: [{ slot: "second" }] }, "localhost:80");
    expect(status, JSON.stringify(body)).toBe(200);
    const d = await read();
    expect(spans(d)).toEqual([["first", 0, 2], ["second", 2, 2], ["second-3", 4, 2], ["third", 6, 2]]);
    // "second-2" is its sound.
    expect(plays(shot(d, "second-3"))).toEqual(plays(shot(was, "second")));
  }, LIMIT);

  it("puts a recording's clip into another composition, with its trim, speed, text, sound and words", async () => {
    const { was } = await worked();
    await ok("POST", "/api/compositions", { name: "other", shots: [], width: 90, height: 160 });
    const names = { [voice(was, "first").id]: "theirs-voice" };
    const d = await ok("POST", "/api/compositions/other/paste", { from: "edit", clips: [{ slot: "first", as: "theirs", names }, { slot: "second" }] });
    expect(spans(d)).toEqual([["theirs", 0, 2], ["second", 2, 2]]);
    for (const [slot, from] of [["theirs", "first"], ["second", "second"]] as const) {
      expect(plays(shot(d, slot))).toEqual(plays(shot(was, from)));
      expect(hears(voice(d, slot), shot(d, slot).start)).toEqual(hears(voice(was, from), shot(was, from).start));
      expect((await readFile(file(`audio/${voice(d, slot).file}`, "other"))).equals(await readFile(file(`audio/${voice(was, from).file}`)))).toBe(true);
      expect(existsSync(file(`shots/${slot}/data.js`, "other"))).toBe(existsSync(file(`shots/${from}/data.js`)));
      const html = await readFile(file(`compositions/${slot}.html`, "other"), "utf8");
      expect(html).not.toContain("refs/composition/edit/");
      expect(html).toContain('data-width="90"');
    }
    expect(d.audio.tracks).toMatchObject([{ voice: true }]);
    expect(spans(await read())).toEqual(spans(was));
    const { composition: back } = await ok<{ composition: CompositionDetail }>("POST", "/api/compositions/other/undo");
    expect(back.shotsInOrder).toEqual([]);
    expect(back.audio.clips).toEqual([]);
  }, LIMIT);

  it("puts back what was cut, as often as asked, after an Undo, and in another composition", async () => {
    const { was, music } = await worked();
    const cut = { slots: ["first", "second"], sounds: [music], texts: [{ slot: "third", id: "alone" }], cut: true };
    const less = await ok("POST", `${EDIT}/delete`, cut);
    expect(spans(less)).toEqual([["third", 0, 2]]);
    const paste = { cut: true, clips: [{ slot: "first", as: "first-back" }, { slot: "second", as: "second-back" }], sounds: [{ id: music, as: "music-back", start: 0 }], texts: [{ slot: "third", id: "alone", start: 0.2 }] };
    const d = await ok("POST", `${EDIT}/paste`, { ...paste, after: "third" });
    expect(spans(d)).toEqual([["third", 0, 2], ["first-back", 2, 2], ["second-back", 4, 2]]);
    for (const slot of ["first", "second"]) {
      const copy = shot(d, `${slot}-back`);
      expect(plays(copy)).toEqual(plays(shot(was, slot)));
      expect(hears(voice(d, copy.slot), copy.start)).toEqual(hears(voice(was, slot), shot(was, slot).start));
    }
    expect(hears(sound(d, "music-back"), 0)).toEqual(hears(sound(was, music), 0));
    expect(shot(d, "third").elements.map(says)).toEqual(shot(was, "third").elements.map(says));

    // Again, with the cut taken back in between: the originals are there, and the names are free ones.
    await ok("POST", `${EDIT}/undo`);
    const { composition: back } = await ok<{ composition: CompositionDetail }>("POST", `${EDIT}/undo`);
    expect(back.shotsInOrder).toEqual(was.shotsInOrder);
    const again = await ok("POST", `${EDIT}/paste`, { cut: true, clips: [{ slot: "second", as: "second-back" }] });
    expect(spans(again)).toEqual([...spans(was), ["second-back", 6, 2]]);

    await ok("POST", "/api/compositions", { name: "other", shots: [], width: 90, height: 160 });
    const there = await ok("POST", "/api/compositions/other/paste", { from: "edit", cut: true, clips: [{ slot: "first" }] });
    expect(plays(there.shotsInOrder[0]!)).toEqual(plays(shot(was, "first")));
    expect(there.audio.clips).toHaveLength(1);
    // Nothing was cut from this one, and a clip that wasn't cut isn't in the cut.
    expect((await send("POST", "/api/compositions/other/paste", { cut: true, clips: [{ slot: "first" }] })).statusCode).toBe(409);
    expect((await send("POST", `${EDIT}/paste`, { cut: true, clips: [{ slot: "third" }] })).statusCode).toBe(409);
  }, LIMIT);

  it("gives a card someone wrote ids of its own, in its style and script too", async () => {
    const html = `<template id="card">
  <style>#card-root { color: red } #title { color: blue }</style>
  <div id="card-root" data-composition-id="card" data-width="160" data-height="90"><h2 id="title">Hi</h2></div>
  <script>(function () { var tl = gsap.timeline({ paused: true }); tl.fromTo("#title", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0); window.__timelines["card"] = tl; })();</script>
</template>
`;
    await ok("POST", `${EDIT}/authored`, { slot: "card", html, seconds: 2 });
    const d = await ok("POST", `${EDIT}/paste`, { clips: [{ slot: "card", as: "twin" }] });
    expect(shot(d, "twin")).toMatchObject({ authored: true, seconds: 2 });
    const twin = await readFile(file("compositions/twin.html"), "utf8");
    expect(twin).toContain('id="twin-title"');
    expect(twin).toContain("#twin-root {");
    expect(twin).toContain("#twin-title {");
    expect(twin).toContain('tl.fromTo("#twin-title"');
    expect(twin).toContain('__timelines["twin"]');
    expect(twin).not.toContain("card");
    // It isn't a recording, so it stays in its composition.
    await ok("POST", "/api/compositions", { name: "other", shots: [], width: 160, height: 90 });
    expect((await send("POST", "/api/compositions/other/paste", { from: "edit", clips: [{ slot: "card" }] })).statusCode).toBe(409);
  }, LIMIT);

  it("refused, changes nothing", async () => {
    const { was, music } = await worked();
    const all = mixed(was, music);
    const files = () => Promise.all(["index.html", "composition.json", "compositions/second.html"].map((f) => readFile(file(f), "utf8")));
    const before = await files();
    for (const [wrong, status] of [
      [{}, 400],
      [{ ...all, before: "second" }, 400],
      [{ ...all, after: "nope" }, 404],
      [{ ...all, clips: [{ slot: "nope" }] }, 404],
      [{ ...all, clips: [{ slot: "first", as: "third" }] }, 409],
      [{ ...all, clips: [{ slot: "first", names: { [music]: "wrong" } }] }, 400],
      [{ ...all, sounds: [{ id: music, start: 1 }] }, 409],
      [{ ...all, sounds: [{ id: "nope", start: 6 }] }, 404],
      [{ ...all, texts: [{ slot: "third", id: "alone", start: 99 }] }, 400],
      [{ ...all, texts: [{ slot: "third", id: "nope", start: 1 }] }, 404],
    ] as const) {
      const res = await send("POST", `${EDIT}/paste`, wrong);
      expect(res.statusCode, `${JSON.stringify(wrong)}: ${res.body}`).toBe(status);
      expect(await files()).toEqual(before);
      expect(existsSync(file("compositions/first-again.html"))).toBe(false);
    }
  }, LIMIT);
});
