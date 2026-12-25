import { execFileSync } from "node:child_process";
import { anchorOf } from "../src/compositions/timeline";
import { GONE_WORD } from "@homestudio/contract/scenes";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CompositionDetail, NarrationBrief } from "@homestudio/contract/api";
import { captionsHtml, castNames, groupCaptions, overridesOf, spelledAsCast } from "../src/compositions/captions";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * Anchors (HomeStudio#106): a scene's start, a cue's start and end and a camera keyframe held to a word
 * of a voice clip (`data-anchor="<clip>:w<n>/<start|end>±<frames>"`), HomeStudio placing them again
 * whenever the words or the voice clips change. The voice leads: an anchored scene's start sets the cut,
 * and a scene longer than its footage holds its last frame. A cut word leaves its anchors at the join.
 * Captions are derived from the words every time, in one root caption host, and only the owner's
 * overrides are kept. A brought-in project takes the voice, captions and anchors in its store copy.
 * Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let project: string;
let sounds: string;

/** "One two three." from 0 s, "Four five six seven." from 2 s: 0.3 s words 0.1 s apart, a second of quiet between. */
const WORDS = [
  { id: "w0", text: "One", start: 0, end: 0.3 },
  { id: "w1", text: "two", start: 0.4, end: 0.7 },
  { id: "w2", text: "three.", start: 0.8, end: 1.1 },
  { id: "w3", text: "Four", start: 2.0, end: 2.3 },
  { id: "w4", text: "five", start: 2.4, end: 2.7 },
  { id: "w5", text: "six", start: 2.8, end: 3.1 },
  { id: "w6", text: "seven.", start: 3.2, end: 3.5 },
];
let words = WORDS;
/** A lapel's "Four five Junie seven." (323), in its own seconds: lapel.wav is voice.wav's 2 to 3.6 s. */
const LAPEL = [
  { id: "w0", text: "Four", start: 0, end: 0.3 },
  { id: "w1", text: "five", start: 0.4, end: 0.7 },
  { id: "w2", text: "Junie", start: 0.8, end: 1.1 },
  { id: "w3", text: "seven.", start: 1.2, end: 1.5 },
];
let lapelWords = LAPEL;
/** A second speaker's "Yes indeed. Quite so." on a mic of their own (325): guest.wav as long as voice.wav, heard only in voice's quiet. */
const GUEST = [
  { id: "w0", text: "Yes", start: 1.3, end: 1.5 },
  { id: "w1", text: "indeed.", start: 1.6, end: 1.9 },
  { id: "w2", text: "Quite", start: 3.8, end: 4.1 },
  { id: "w3", text: "so.", start: 4.2, end: 4.5 },
];

beforeAll(async () => {
  sounds = path.join(path.dirname(await makeStore()), "sounds");
  await mkdir(sounds, { recursive: true });
  const gate = "if(lt(t,1.2),lt(mod(t,0.4),0.3),if(between(t,2,3.6),lt(mod(t-2,0.4),0.3),0))";
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=5:c=pink:a=0.5:r=48000", "-af", `asetnsamples=480,volume='${gate}':eval=frame`, "-ac", "1", path.join(sounds, "voice.wav")]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", "2", "-t", "1.6", "-i", path.join(sounds, "voice.wav"), path.join(sounds, "lapel.wav")]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=5:c=pink:a=0.5:r=48000", "-af", "asetnsamples=480,volume='between(t,1.3,1.9)+between(t,3.8,4.5)':eval=frame", "-ac", "1", path.join(sounds, "guest.wav")]);
});

beforeEach(async () => {
  words = WORDS;
  lapelWords = LAPEL;
  const made = await makeProducer();
  project = made.project;
  // A shot of 5 s at 30 fps, its data track one row a frame: its footage runs 5 s.
  const dir = path.join(made.shots, "long");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 150 })));
  await writeFile(path.join(dir, "clip.mp4"), "0123456789");
  await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 150 }, (_, frame) => ({ frame }))));
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async (audio) => ({ model: "parakeet-tdt-0.6b-v3", words: path.basename(audio).startsWith("lapel") ? lapelWords : path.basename(audio).startsWith("guest") ? GUEST : words }) });
});

afterEach(async () => {
  await engine.close();
});

type Method = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";
const call = (method: Method, url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const ok = async (method: Method, url: string, payload?: unknown, headers?: Record<string, string>) => {
  const res = await call(method, url, payload, headers);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as CompositionDetail;
};
const near = (actual: number | null | undefined, expected: number, within = 0.04) => {
  expect(actual).not.toBeNull();
  expect(Math.abs((actual ?? NaN) - expected), `${actual} is not within ${within} of ${expected}`).toBeLessThan(within);
};

/** Waits for a file's transcript, and what its words place, to settle. */
async function transcribed(name: string, file = "voice.wav"): Promise<CompositionDetail> {
  for (let i = 0; i < 200; i++) {
    const d = await ok("GET", `/api/compositions/${name}`);
    const state = d.audio.files.find((f) => f.file === file)?.transcript.state;
    if (state === "done") return d;
    if (state === "failed") throw new Error("The transcript failed.");
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("The transcript never settled.");
}

/** A voice track A1 with voice.wav on it at `start`, transcribed. */
async function voiced(name: string, start: number): Promise<CompositionDetail> {
  await ok("PATCH", `/api/compositions/${name}/audio/tracks/1`, { voice: true });
  await ok("POST", `/api/compositions/${name}/audio/files?name=voice.wav&track=1&start=${start}`, await readFile(path.join(sounds, "voice.wav")), { "content-type": "audio/wav" });
  return transcribed(name);
}

/** Three 5 s scenes of the long shot, end to end, and the voice from 4 s: "Four" at 6 s, "seven." ending at 7.5 s. */
async function cut(): Promise<CompositionDetail> {
  await ok("POST", "/api/compositions", { name: "mix", shots: [{ producer: "t", shot: "long" }, { producer: "t", shot: "long" }, { producer: "t", shot: "long" }] });
  return voiced("mix", 4);
}

const scene = (d: CompositionDetail, i: number) => d.shotsInOrder[i]!;
const anchor = (d: CompositionDetail, body: Record<string, unknown>) => ok("PUT", `/api/compositions/${d.name}/anchors`, body);

describe("a scene's start anchored to a word", () => {
  it("sets the cut: the scene before it runs until the word, holding its last frame past its footage", async () => {
    const d = await cut();
    const [, second] = d.shotsInOrder;
    const held = await anchor(d, { slot: second!.slot, word: "voice:w3", edge: "start" });
    // "Four" starts 2 s into the voice, which starts at 4 s: the second scene starts at 6 s.
    near(scene(held, 1).start, 6);
    near(scene(held, 0).seconds, 6);
    expect(scene(held, 1).anchor).toMatchObject({ word: "voice:w3", edge: "start", frames: 0, text: "Four", flag: null });
    near(scene(held, 1).anchor!.at, 6);
    // Its footage runs 5 s: the first scene holds its last frame for 1 s.
    near(scene(held, 0).hold, 1);
    expect(scene(held, 1).hold).toBeUndefined();
    // The scenes stay end to end.
    near(scene(held, 2).start, scene(held, 1).start + scene(held, 1).seconds, 0.002);
    const index = await readFile(path.join(store, "compositions", "mix", "index.html"), "utf8");
    expect(index).toContain(`data-anchor="voice:w3/start+0"`);

    // Three frames early: 0.1 s before the word.
    const early = await anchor(d, { slot: second!.slot, word: "voice:w3", edge: "start", frames: -3 });
    near(scene(early, 1).start, 5.9);
    expect(scene(early, 1).anchor).toMatchObject({ ref: "voice:w3/start-3", frames: -3 });
  });

  it("runs the last scene on until the voice ends, once a scene is anchored", async () => {
    const d = await cut();
    await ok("PUT", `/api/compositions/mix/scenes/${scene(d, 1).slot}/length`, { seconds: 1 });
    await ok("PUT", `/api/compositions/mix/scenes/${scene(d, 2).slot}/length`, { seconds: 1 });
    // The second scene on "Four" at 6 s, the third after it at 7 s: the voice ends at 9 s, so the third runs 2 s.
    const held = await anchor(d, { slot: scene(d, 1).slot, word: "voice:w3" });
    near(scene(held, 2).start, 7);
    near(scene(held, 2).seconds, 2);
    near(held.seconds, 9);
    // Within its footage: nothing held.
    expect(scene(held, 2).hold).toBeUndefined();
  });

  it("refuses the first scene, a word the voice hasn't got, and a clip that isn't there", async () => {
    const d = await cut();
    expect((await call("PUT", "/api/compositions/mix/anchors", { slot: scene(d, 0).slot, word: "voice:w3" })).statusCode).toBe(400);
    expect((await call("PUT", "/api/compositions/mix/anchors", { slot: scene(d, 1).slot, word: "voice:w99" })).statusCode).toBe(400);
    expect((await call("PUT", "/api/compositions/mix/anchors", { slot: scene(d, 1).slot, word: "nobody:w1" })).statusCode).toBe(400);
  });

  it("is taken off with a null word, leaving the scene where it is", async () => {
    const d = await cut();
    await anchor(d, { slot: scene(d, 1).slot, word: "voice:w3" });
    const off = await anchor(d, { slot: scene(d, 1).slot, word: null });
    expect(scene(off, 1).anchor).toBeUndefined();
    near(scene(off, 1).start, 6);
    expect(await readFile(path.join(store, "compositions", "mix", "index.html"), "utf8")).not.toContain("data-anchor");
  });
});

describe("anchored items follow their words", () => {
  /** The second scene starts on "Four"; its caption runs from "five" to the end of "seven.", and its camera frames on "six". */
  async function anchored(): Promise<{ d: CompositionDetail; slot: string }> {
    const d = await cut();
    const slot = scene(d, 1).slot;
    await anchor(d, { slot, word: "voice:w3" });
    await ok("PUT", "/api/compositions/mix/cues", { slot, cue: { id: `${slot}-say`, kind: "caption", start: 0, duration: 1, text: "Five to seven", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null } });
    await ok("PUT", `/api/compositions/mix/scenes/${slot}/camera`, { actions: [{ t: 0, do: "wide" }, { t: 2, do: "frame", who: "all", size: "close" }] });
    await anchor(d, { slot, id: `${slot}-say`, word: "voice:w4" });
    await anchor(d, { slot, id: `${slot}-say`, end: true, word: "voice:w6", edge: "end" });
    const camera = (await ok("GET", "/api/compositions/mix")).shotsInOrder[1]!.elements.find((e) => e.props.camera === "frame")!;
    return { d: await anchor(d, { slot, id: camera.id, word: "voice:w5" }), slot };
  }
  const say = (d: CompositionDetail) => scene(d, 1).elements.find((e) => e.id.endsWith("-say"))!;
  const framed = (d: CompositionDetail) => scene(d, 1).elements.find((e) => e.props.camera === "frame")!;

  it("places a cue's start and end and a camera keyframe on their words, in seconds of their scene", async () => {
    const { d } = await anchored();
    // The scene starts at 6 s: "five" at 6.4 s, "seven." ending at 7.5 s, "six" at 6.8 s.
    near(say(d).start, 0.4);
    near(say(d).duration, 1.1);
    expect(say(d).anchor).toMatchObject({ word: "voice:w4", edge: "start", text: "five", flag: null });
    expect(say(d).anchorEnd).toMatchObject({ word: "voice:w6", edge: "end", text: "seven.", flag: null });
    near(framed(d).start, 0.8);
    expect(scene(d, 1).camera.map((a) => a.do)).toEqual(["wide", "frame"]);
    near(scene(d, 1).camera[1]!.t, 0.8);
    // The wide keyframe before it now lasts until it.
    near(scene(d, 1).elements.find((e) => e.props.camera === "wide")!.duration, 0.8);
  });

  it("moves with the voice clip, and with a word retimed", async () => {
    await anchored();
    // The voice a second earlier: everything anchored a second earlier with it, the first scene now 5 s, no hold.
    const moved = await ok("PATCH", "/api/compositions/mix/audio/clips/voice", { start: 3 });
    near(scene(moved, 1).start, 5);
    expect(scene(moved, 0).hold).toBeUndefined();
    near(say(moved).start, 0.4);

    // "five" retimed to start at 2.5 s of the file: the caption starts 0.1 s later in its scene.
    const retimed = await ok("PATCH", "/api/compositions/mix/audio/files/voice.wav/transcript/words/w4", { start: 2.5 });
    near(say(retimed).start, 0.5);
    near(say(retimed).duration, 1.0);
    near(scene(retimed, 1).start, 5);
  });

  it("keeps anchors and caption overrides on the same words when the file is transcribed again and its words renumber (HomeStudio#194)", async () => {
    await anchored();
    await ok("PATCH", "/api/compositions/mix/captions", { hide: { "voice:w1": true }, text: { "voice:w6": "7." }, breaks: { "voice:w5": true } });
    // A word more at the start, 0.2 s in: every id after it is one more, every time 0.2 s later.
    words = [{ id: "w0", text: "Okay", start: 0, end: 0.15 }, ...WORDS.map((w, i) => ({ ...w, id: `w${i + 1}`, start: w.start + 0.2, end: w.end + 0.2 }))];
    await ok("POST", "/api/compositions/mix/audio/files/voice.wav/transcript");
    const d = await transcribed("mix");
    expect(scene(d, 1).anchor).toMatchObject({ word: "voice:w4", text: "Four", flag: null });
    expect(say(d).anchor).toMatchObject({ word: "voice:w5", text: "five", flag: null });
    expect(say(d).anchorEnd).toMatchObject({ word: "voice:w7", text: "seven.", flag: null });
    expect(framed(d).anchor).toMatchObject({ word: "voice:w6", text: "six", flag: null });
    expect(d.captions).toMatchObject({ hide: ["voice:w2"], text: { "voice:w7": "7." }, breaks: ["voice:w6"] });
  });

  it("flags an anchor on a word the file no longer has when it is transcribed again, as it always did", async () => {
    await anchored();
    words = WORDS.slice(0, 6);
    await ok("POST", "/api/compositions/mix/audio/files/voice.wav/transcript");
    const d = await transcribed("mix");
    expect(say(d).anchorEnd).toMatchObject({ word: "voice:w999999", flag: "missing" });
    expect(say(d).anchor).toMatchObject({ word: "voice:w4", text: "five", flag: null });
  });

  it("flags an anchor on a word dropped from the middle, and does not leave it on the word that now holds its id", async () => {
    await anchored();
    await ok("PATCH", "/api/compositions/mix/captions", { hide: { "voice:w4": true, "voice:w1": true }, text: { "voice:w4": "5" } });
    // "five" (w4) gone: "six" is now w4 and "seven." w5. The cue starting on "five" must not slide onto "six".
    words = WORDS.filter((w) => w.id !== "w4").map((w, i) => ({ ...w, id: `w${i}` }));
    await ok("POST", "/api/compositions/mix/audio/files/voice.wav/transcript");
    const d = await transcribed("mix");
    expect(say(d).anchor).toMatchObject({ edge: "start", text: null, flag: "missing" });
    expect(say(d).anchor!.word).not.toBe("voice:w4");
    expect(say(d).anchorEnd).toMatchObject({ word: "voice:w5", text: "seven.", flag: null });
    expect(framed(d).anchor).toMatchObject({ word: "voice:w4", text: "six", flag: null });
    expect(scene(d, 1).anchor).toMatchObject({ word: "voice:w3", text: "Four", flag: null });
    // The override on the gone word is dropped, not laid on "six"; the one on "two" stays.
    expect(d.captions).toMatchObject({ hide: ["voice:w1"], text: {} });
  });

  it("closes up round a cut word: later words move up, an anchor on the cut word sits at the join, flagged, and undo brings it back", async () => {
    const { slot } = await anchored();
    // Cutting "Four" takes out 1.55–2.35 s of the file: the middle of the pause before it to the middle of the quiet after it.
    const cutDetail = await ok("POST", "/api/compositions/mix/audio/clips/voice/cut", { from: "w3" });
    const clips = cutDetail.audio.clips.filter((c) => c.track === 1);
    expect(clips.map((c) => [c.id, c.wordsOf])).toEqual([["voice", "voice"], ["voice-2", "voice"]]);
    near(clips[0]!.duration, 1.55, 0.02);
    near(clips[1]!.start, 5.55, 0.02);
    near(clips[1]!.mediaStart, 2.35, 0.02);
    // The scene anchored to "Four" sits where the cut closed up, flagged.
    near(scene(cutDetail, 1).start, clips[1]!.start, 0.002);
    expect(scene(cutDetail, 1).anchor).toMatchObject({ word: "voice:w3", flag: "cut" });
    // "five" now plays 0.05 s after the join, "six" 0.45 s after it.
    near(say(cutDetail).start, 0.05);
    near(framed(cutDetail).start, 0.45);
    near(say(cutDetail).duration, 1.1);

    const undone = (await ok("POST", "/api/compositions/mix/undo")) as unknown as { composition: CompositionDetail };
    const back = undone.composition;
    expect(back.audio.clips.filter((c) => c.track === 1).map((c) => c.id)).toEqual(["voice"]);
    expect(scene(back, 1).anchor).toMatchObject({ word: "voice:w3", flag: null });
    near(say(back).start, 0.4);
    expect(scene(back, 1).slot).toBe(slot);
  });

  it("lets a cue go of a word when it's moved or trimmed there by hand, and keeps a keyframe's through its camera track set again", async () => {
    const { d, slot } = await anchored();
    const kept = await ok("PUT", `/api/compositions/mix/scenes/${slot}/camera`, { actions: scene(d, 1).camera });
    expect(framed(kept).anchor).toMatchObject({ word: "voice:w5" });
    // Its end trimmed: only its end lets go.
    const trimmed = await ok("PATCH", "/api/compositions/mix/elements", { slot, id: say(d).id, duration: 0.5 });
    expect(say(trimmed).anchor).toMatchObject({ word: "voice:w4" });
    expect(say(trimmed).anchorEnd).toBeUndefined();
    near(say(trimmed).duration, 0.5);
    // Moved whole: its start lets go too, and it stays where it was put.
    const moved = await ok("PATCH", "/api/compositions/mix/elements/times", { edits: [{ slot, id: say(d).id, start: 2 }] });
    expect(say(moved).anchor).toBeUndefined();
    near(say(moved).start, 2);
  });

  it("lists what holds each word in narration_brief, and set_anchor anchors over MCP", async () => {
    const { d, slot } = await anchored();
    const brief = (await mcp("narration_brief", { name: "mix" })) as NarrationBrief;
    const byId = new Map(brief.voices[0]!.words.map((w) => [w.id, w.anchored]));
    expect(byId.get("voice:w3")).toEqual([`scene:${slot}`]);
    expect(byId.get("voice:w4")).toEqual([`cue:${slot}/${say(d).id}`]);
    expect(byId.get("voice:w6")).toEqual([`cue-end:${slot}/${say(d).id}`]);
    expect(byId.get("voice:w0")).toEqual([]);

    const third = scene(d, 2).slot;
    const after = (await mcp("set_anchor", { name: "mix", slot: third, word: "voice:w6", edge: "end", frames: 6 }, true)) as CompositionDetail;
    near(scene(after, 2).start, 7.7);
    expect(scene(after, 2).anchor).toMatchObject({ ref: "voice:w6/end+6" });
  });
});

describe("captions", () => {
  it("are grouped from the words every time, in one root caption host, each group enveloping its words for 0.5 s or more", async () => {
    const d = await cut();
    expect(d.captions).toMatchObject({ src: "compositions/captions.html", hidden: false, hide: [], text: {}, breaks: [] });
    const groups = d.captions!.groups;
    expect(groups.map((g) => [g.text, g.words])).toEqual([
      ["One two three.", ["voice:w0", "voice:w1", "voice:w2"]],
      ["Four five six seven.", ["voice:w3", "voice:w4", "voice:w5", "voice:w6"]],
    ]);
    // Not a comedian's (327): in 80 ms before the first word, as before 320; out 0.6 s after the last, or 50 ms before the next group.
    near(groups[0]!.start, 3.92, 0.03);
    near(groups[0]!.end, 5.7);
    near(groups[1]!.start, 5.92, 0.03);
    near(groups[1]!.end, 8.1);

    const index = await readFile(path.join(store, "compositions", "mix", "index.html"), "utf8");
    const host = /<div[^>]*data-track-kind="captions"[^>]*>/.exec(index)?.[0] ?? "";
    expect(host).toContain('data-composition-src="compositions/captions.html"');
    expect(host).toContain('data-start="0"');
    const file = await readFile(path.join(store, "compositions", "mix", "compositions", "captions.html"), "utf8");
    // Studio's caption editor reads an inline TRANSCRIPT, each word its own entry with its own times.
    const transcript = JSON.parse(/const TRANSCRIPT = (\[.*?\]);/s.exec(file)![1]!) as { id: string; text: string; start: number; end: number }[];
    expect(transcript.map((w) => w.text)).toEqual(["One", "two", "three.", "Four", "five", "six", "seven."]);
    near(transcript[3]!.start, 6);
    expect(file).toContain('class="caption-group"');
    // A word isn't a clip of its own: HyperFrames would show it only while it's said.
    expect(file).not.toMatch(/class="word"[^>]*data-start=/);
    expect(file).toContain('visibility: "hidden"');
    // A group whole, its lines balanced, as the rail was before 320: no word waits to be said.
    expect(file).not.toContain("data-said");
    expect(file).toContain("text-wrap: balance");
    expect(host).not.toContain("data-reveal");
    // The captions host isn't a scene.
    expect(d.shotsInOrder).toHaveLength(3);
  });

  it("keep only the owner's overrides: a word hidden, a word shown as other text, a break", async () => {
    await cut();
    const edited = await ok("PATCH", "/api/compositions/mix/captions", { hide: { "voice:w1": true }, text: { "voice:w6": "7." }, breaks: { "voice:w5": true } });
    expect(edited.captions).toMatchObject({ hide: ["voice:w1"], text: { "voice:w6": "7." }, breaks: ["voice:w5"] });
    expect(edited.captions!.groups.map((g) => g.text)).toEqual(["One three.", "Four five", "six 7."]);
    // "Four five" goes as "five" ends: 50 ms before "six" comes in, 80 ms early, would be before it.
    near(edited.captions!.groups[1]!.end, 6.72);
    const index = await readFile(path.join(store, "compositions", "mix", "index.html"), "utf8");
    expect(index).toContain('data-caption-hide="voice:w1"');
    // The words placed again keep them: a voice moved still hides "two".
    const moved = await ok("PATCH", "/api/compositions/mix/audio/clips/voice", { start: 3 });
    expect(moved.captions!.groups[0]!.text).toBe("One three.");
    near(moved.captions!.groups[0]!.start, 2.92, 0.03);
  });

  it("paint over every scene: a scene put on after the voice made them goes under them", async () => {
    await cut();
    // As cut-bits cuts a stack: the voice (and so the captions host) first, a scene after it.
    await ok("POST", "/api/compositions/mix/shots", { shots: [{ producer: "t", shot: "long" }] });
    const index = await readFile(path.join(store, "compositions", "mix", "index.html"), "utf8");
    const at = (pattern: RegExp) => [...index.matchAll(pattern)].map((m) => m.index!);
    const captions = at(/<div[^>]*data-track-kind="captions"/g);
    expect(captions).toHaveLength(1);
    const scenes = at(/<div[^>]*data-track-kind="graphics"/g);
    expect(scenes).toHaveLength(4);
    for (const s of scenes) expect(s).toBeLessThan(captions[0]!);
  });

  it("moved over the scenes as the composition plays are over them in what that first play is served (325)", async () => {
    await cut();
    const file = path.join(store, "compositions", "mix", "index.html");
    const index = await readFile(file, "utf8");
    // Made before captions painted over every scene: the host before the scenes.
    const host = /<div[^>]*data-track-kind="captions"[^>]*><\/div>\s*/.exec(index)![0];
    const first = index.search(/<div[^>]*data-track-kind="graphics"/);
    await writeFile(file, index.slice(0, first) + host + index.slice(first).replace(host, ""));
    const served = (await call("GET", "/api/compositions/mix/files/index.html")).body;
    const at = (pattern: RegExp) => [...served.matchAll(pattern)].map((m) => m.index!);
    const captions = at(/<div[^>]*data-track-kind="captions"/g);
    expect(captions).toHaveLength(1);
    for (const s of at(/<div[^>]*data-track-kind="graphics"/g)) expect(s).toBeLessThan(captions[0]!);
  });

  it("made before a change to how they are made are made again before the composition plays or renders, as one follow", async () => {
    await cut();
    const file = path.join(store, "compositions", "mix", "compositions", "captions.html");
    const edits = path.join(store, "compositions", "mix", "edits.jsonl");
    const lines = async () => (await readFile(edits, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { kind: string; label: string });
    // Captions as the rail made them before 320 (byte for byte, as "the caption grouping" pins), as the owner's compositions have
    // them: played and rendered, nothing is written (327).
    const made = await readFile(file, "utf8");
    const before = (await lines()).length;
    expect((await call("GET", "/api/compositions/mix/files/index.html")).statusCode).toBe(200);
    expect(await readFile(file, "utf8")).toBe(made);
    expect(await lines()).toHaveLength(before);
    // Made word by word by 320 though not a comedian's: made again as before, one follow.
    await writeFile(file, made.replace('class="word"', 'class="word" data-said="0"'));
    await call("GET", "/api/compositions/mix/files/index.html");
    expect(await readFile(file, "utf8")).toBe(made);
    expect((await lines()).at(-1)).toMatchObject({ kind: "follow", label: "its captions made again from the words" });
    // As made: nothing more.
    const after = (await lines()).length;
    await call("GET", "/api/compositions/mix/files/index.html");
    expect(await lines()).toHaveLength(after);
  });

  it("come on word by word in a comedian's composition, as its host says, made again as one follow on its first play (327)", async () => {
    await cut();
    const index = path.join(store, "compositions", "mix", "index.html");
    const file = path.join(store, "compositions", "mix", "compositions", "captions.html");
    await writeFile(index, (await readFile(index, "utf8")).replace('data-track-kind="captions"', 'data-track-kind="captions" data-reveal="words"'));
    await call("GET", "/api/compositions/mix/files/index.html");
    const made = await readFile(file, "utf8");
    expect(made).toMatch(/class="word"[^>]*data-said="0"/);
    expect(made).toContain('.word[data-said="0"] { display: none; }');
    const log = (await readFile(path.join(store, "compositions", "mix", "edits.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { kind: string; label: string });
    expect(log.at(-1)).toMatchObject({ kind: "follow", label: "its captions made again from the words" });
    // In with the first word, never before it.
    const d = await ok("GET", "/api/compositions/mix");
    near(d.captions!.groups[0]!.start, 4, 0.03);
    near(d.captions!.groups[1]!.start, 6, 0.03);
  });

  it("read a lapel's words where it plays and the room's elsewhere, never both, and the room's again where the lapel is silent (323)", async () => {
    await cut();
    // The room recorder on A1 from 4 s, as a stack's cut puts it; a lapel on voice track A2 from 6 s, over "Four five six seven." only.
    await ok("PATCH", "/api/compositions/mix/audio/tracks/2", { voice: true });
    await ok("POST", "/api/compositions/mix/audio/files?name=lapel.wav&track=2&start=6", await readFile(path.join(sounds, "lapel.wav")), { "content-type": "audio/wav" });
    const d = await transcribed("mix", "lapel.wav");
    const lapel = d.audio.clips.find((c) => c.file === "lapel.wav")!.id;
    expect(d.captions!.groups.map((g) => [g.text, g.words])).toEqual([
      // Where no lapel plays, the room's words.
      ["One two three.", ["voice:w0", "voice:w1", "voice:w2"]],
      // Where it plays, the lapel's alone: the room's "Four five six seven." there are dropped.
      ["Four five Junie seven.", [0, 1, 2, 3].map((i) => `${lapel}:w${i}`)],
    ]);
    near(d.captions!.groups[1]!.start, 5.92, 0.03);
    // The lapel silenced: it isn't heard, so the room's words are read there again.
    const quiet = await ok("PATCH", `/api/compositions/mix/audio/clips/${lapel}`, { volume: 0 });
    expect(quiet.captions!.groups.map((g) => g.text)).toEqual(["One two three.", "Four five six seven."]);
  });

  it("reads the same word heard on a lapel and the room once when their middles are up to 0.5 s apart, not twice (337)", async () => {
    await cut();
    // The lapel hears each word 0.4 s after the room does: "Four" (6.0 s in the room, 6.4 s on the lapel) is no longer within 0.15 s of itself.
    lapelWords = LAPEL.map((w) => ({ ...w, start: w.start + 0.4, end: w.end + 0.4 }));
    await ok("PATCH", "/api/compositions/mix/audio/tracks/2", { voice: true });
    await ok("POST", "/api/compositions/mix/audio/files?name=lapel.wav&track=2&start=6", await readFile(path.join(sounds, "lapel.wav")), { "content-type": "audio/wav" });
    const d = await transcribed("mix", "lapel.wav");
    const spoken = d.captions!.groups.flatMap((g) => g.text.split(" "));
    expect(spoken).toEqual(["One", "two", "three.", "Four", "five", "Junie"]);
  });

  it("read two speakers on two mics both, each word where it is said: only a word heard on both at once is one (325)", async () => {
    await cut();
    // An interview: the host on A1 from 4 s, the guest on a mic of their own on A2 from 4 s, as long, talking in the host's pauses.
    await ok("PATCH", "/api/compositions/mix/audio/tracks/2", { voice: true });
    await ok("POST", "/api/compositions/mix/audio/files?name=guest.wav&track=2&start=4", await readFile(path.join(sounds, "guest.wav")), { "content-type": "audio/wav" });
    const d = await transcribed("mix", "guest.wav");
    const guest = d.audio.clips.find((c) => c.file === "guest.wav")!.id;
    expect(d.captions!.groups.map((g) => g.text)).toEqual(["One two three.", "Yes indeed.", "Four five six seven.", "Quite so."]);
    expect(d.captions!.groups.flatMap((g) => g.words).filter((w) => w.startsWith(`${guest}:`))).toHaveLength(4);
  });

  it("play in every format, laid out for each on the rail", async () => {
    await cut();
    await ok("POST", "/api/compositions/mix/formats", { width: 1080, height: 1920 });
    const tall = await call("GET", "/api/compositions/mix/files/index.html?format=9x16");
    expect(tall.body).toMatch(/data-track-kind="captions"[^>]*data-composition-src="homestudio-made\/formats\/9x16\/compositions\/captions\.html"|data-composition-src="homestudio-made\/formats\/9x16\/compositions\/captions\.html"[^>]*data-track-kind="captions"/);
    const copy = await readFile(path.join(store, "compositions", "mix", "homestudio-made", "formats", "9x16", "compositions", "captions.html"), "utf8");
    expect(copy).toContain('data-width="1080"');
    expect(copy).toContain('data-height="1920"');
    // Lower third in a wide frame, 600–700 px up in a tall one: the rail's place read off the frame's shape.
    expect(copy).toMatch(/@container \(max-aspect-ratio: 3\/4\)/);
  });
});

describe("the caption grouping", () => {
  const w = (id: string, text: string, start: number, end: number) => ({ id, text, start, end });
  it("breaks at six words or 2.5 s, merges a word left alone into the group before it, and keeps every group 0.5 s or more", () => {
    const many = ["a", "b", "c", "d", "e", "f", "g"].map((t, i) => w(`v:w${i}`, t, i * 0.3, i * 0.3 + 0.25));
    expect(groupCaptions(many, {}).map((g) => g.words.length)).toEqual([7]);
    // "three" would end 2.6 s after "one" starts.
    const long = ["one", "two", "three", "four"].map((t, i) => w(`v:w${i}`, t, i * 0.9, i * 0.9 + 0.8));
    expect(groupCaptions(long, {}).map((g) => g.text)).toEqual(["one two", "three four"]);
    // "Hi." alone would be on screen 70 ms before "There you": it joins them.
    const short = groupCaptions([w("v:w0", "Hi.", 0, 0.1), w("v:w1", "There", 0.2, 0.3), w("v:w2", "you", 0.35, 0.4)], {});
    expect(short.map((g) => g.text)).toEqual(["Hi. There you"]);
    for (const g of short) expect(g.end - g.start).toBeGreaterThanOrEqual(0.5 - 1e-9);
  });

  /**
   * The words on screen at `t` as the rail's file shows them (320): the group whose window holds `t`, and of it only the words
   * whose start is at or before `t`, each one unseen (`data-said="0"`) until the script sets it said at its own start.
   */
  const onScreen = (html: string, t: number): string => {
    expect(html).toContain('.word[data-said="0"] { display: none; }');
    expect(html).toContain('tl.set(w, { attr: { "data-said": "1" } }, Math.max(g.in, Number(w.getAttribute("data-word-start")) || 0))');
    const group = [...html.matchAll(/<div class="caption-group"[^>]*data-in="([\d.]+)" data-out="([\d.]+)">(.*?)<\/div>/g)].find((m) => Number(m[1]) <= t && t < Number(m[2]));
    if (!group) return "";
    return [...group[3]!.matchAll(/<span class="word"[^>]*data-word-start="([\d.]+)"[^>]*data-said="0"[^>]*>([^<]*)<\/span>/g)]
      .filter((m) => Number(m[1]) <= t)
      .map((m) => m[2])
      .join(" ");
  };
  /** A comedian's composition: word by word (320, 327). */
  const W = { words: true };
  const rail = (words: ReturnType<typeof w>[], o: { words?: boolean } = W) => captionsHtml(groupCaptions(words, o), words, o, { width: 1080, height: 1920 }, 10);

  it("never shows a word before it is said: a group whose last word is the punchline shows it only from its start", () => {
    // "I think you didn't promote my tape." in one breath, "tape." the punchline.
    const said = ["I", "think", "you", "didn't", "promote", "tape."].map((t, i) => w(`v:w${i}`, t, 1 + i * 0.25, 1 + i * 0.25 + 0.2));
    expect(groupCaptions(said, W).map((g) => g.text)).toEqual(["I think you didn't promote tape."]);
    const html = rail(said);
    // Nothing before the first word, the line growing as it is said, the punchline only once it starts, and all of it until the group goes.
    expect(onScreen(html, 0.99)).toBe("");
    expect(onScreen(html, 1)).toBe("I");
    expect(onScreen(html, 1.6)).toBe("I think you");
    expect(onScreen(html, 2.249)).toBe("I think you didn't promote");
    expect(onScreen(html, 2.25)).toBe("I think you didn't promote tape.");
    expect(onScreen(html, 2.8)).toBe("I think you didn't promote tape.");
    // At every frame of a second, no word whose start is after it.
    for (let f = 0; f <= 90; f++) {
      const t = f / 30;
      for (const word of onScreen(html, t).split(" ").filter(Boolean)) expect(said.find((x) => x.text === word)!.start).toBeLessThanOrEqual(t + 1e-9);
    }
  });

  it("give an unsaid word no room: a group partly said is a box of the words said so far, its first line fixed as the rest come (323)", () => {
    const said = ["I", "think", "you", "didn't", "promote", "my", "feelings,", "our"].slice(0, 6).map((t, i) => w(`v:w${i}`, t, 1 + i * 0.25, 1 + i * 0.25 + 0.2));
    const html = rail(said);
    // Unsaid, a word isn't laid out at all: no box sized for words to come ("I" alone in a full-width box).
    expect(html).toContain('.word[data-said="0"] { display: none; }');
    expect(html).not.toMatch(/\.word\[data-said="0"\] \{ visibility: hidden/);
    // Lines are never balanced again as words come, so a word shown never moves to another line; the group hangs from its
    // top, so a second line doesn't lift the first; each line is its own box round its words, never the rail's whole width.
    expect(html).not.toContain("text-wrap: balance");
    expect(html).toMatch(/\.caption-group \{[^}]*top: 75%;[^}]*text-align: center;/);
    expect(html).not.toMatch(/\.caption-group \{[^}]*(bottom|display: flex)/);
    expect(html).toMatch(/\.caption-line \{[^}]*box-decoration-break: clone;/);
    // What the box holds at each moment: the words said, nothing else of the group.
    expect(onScreen(html, 1)).toBe("I");
    expect(onScreen(html, 1.5)).toBe("I think you");
    expect(onScreen(html, 2.25)).toBe("I think you didn't promote my");
  });

  it("splits a group at a laugh in the middle, the word before it stretched over the laugh or not, so the line after starts a group of its own", () => {
    // A transcriber stretches "mother" over the laugh: 0.15 s between the words, but the voice stopped 1 s into it.
    const stretched = [w("v:w0", "listen", 0, 0.2), w("v:w1", "to", 0.25, 0.35), w("v:w2", "their", 0.4, 0.5), w("v:w3", "mother", 0.55, 1.95), w("v:w4", "I", 2.1, 2.15), w("v:w5", "was", 2.2, 2.3)];
    expect(groupCaptions(stretched, W).map((g) => g.text)).toEqual(["listen to their mother", "I was"]);
    // A laugh as a pause of 0.8 s: the punchline comes in with its own first word, nothing of it before.
    const paused = [w("v:w0", "she", 0, 0.2), w("v:w1", "said", 0.25, 0.45), w("v:w2", "it's", 0.5, 0.6), w("v:w3", "because", 1.4, 1.7), w("v:w4", "Kris", 1.75, 2)];
    const groups = groupCaptions(paused, W);
    expect(groups.map((g) => g.text)).toEqual(["she said it's", "because Kris"]);
    expect(groups[1]!.start).toBe(1.4);
    expect(onScreen(rail(paused), 1.19)).toBe("she said it's");
    expect(onScreen(rail(paused), 1.39)).toBe("");
    expect(onScreen(rail(paused), 1.4)).toBe("because");
  });

  it("never leaves a word stretched over a laugh hanging through it: its group goes 0.6 s after the word's first second, and the next comes in with its own first word", () => {
    // A real set: "I" heard 13.56–18.3 s, the laugh after it stretched into it, then "told you" at 18.3 s.
    const laugh = [w("v:w0", "them.", 11.06, 12.16), w("v:w1", "I", 13.56, 18.3), w("v:w2", "told", 18.3, 18.5), w("v:w3", "you", 18.55, 18.7)];
    const groups = groupCaptions(laugh, W);
    expect(groups.map((g) => [g.text, g.start, g.end])).toEqual([
      ["them.", 11.06, 12.66],
      ["I", 13.56, 15.16],
      ["told you", 18.3, 19.3],
    ]);
    expect(onScreen(rail(laugh), 16)).toBe("");
  });

  it("shows a group whole everywhere but a comedian's composition, as before 320: in 80 ms before its first word, its lines balanced (327)", async () => {
    const said = ["I", "think", "you", "didn't", "promote", "tape."].map((t, i) => w(`v:w${i}`, t, 1 + i * 0.25, 1 + i * 0.25 + 0.2));
    const groups = groupCaptions(said, {});
    expect(groups.map((g) => [g.text, g.start])).toEqual([["I think you didn't promote tape.", 0.92]]);
    const html = rail(said, {});
    expect(html).not.toContain("data-said");
    expect(html).toContain("text-wrap: balance");
    expect(html).toMatch(/\.caption-group \{[^}]*bottom: 11%; display: flex;/);
    // A stretched word isn't cut at 1 s, and a short group joins across a pause, as before 320.
    const stretched = [w("v:w0", "listen", 0, 0.2), w("v:w1", "to", 0.25, 0.35), w("v:w2", "their", 0.4, 0.5), w("v:w3", "mother", 0.55, 1.95), w("v:w4", "I", 2.1, 2.15), w("v:w5", "was", 2.2, 2.3)];
    expect(groupCaptions(stretched, {}).map((g) => g.text)).toEqual(["listen to their mother I was"]);
    // Byte for byte as the rail made them before 320, plain and in a brand's style: a composition made then is never written again.
    const voice = [["One", 0, 0.3], ["two", 0.4, 0.7], ["three.", 0.8, 1.1], ["Four", 2, 2.3], ["five", 2.4, 2.7], ["six", 2.8, 3.1], ["seven.", 3.2, 3.5]].map(([t, a, b], i) => w(`voice:w${i}`, t as string, (a as number) + 4, (b as number) + 4));
    const style = { font: "Lilita One", colour: "#FFFFFF", lit: "#FFE51A", shadow: "#E9418C", box: false as const, upper: true, scale: 1.45 };
    expect(captionsHtml(groupCaptions(voice, {}), voice, {}, { width: 1920, height: 1080 }, 15) + captionsHtml(groupCaptions(voice, { style }), voice, { style }, { width: 1080, height: 1920 }, 15)).toBe(
      await readFile(path.join(import.meta.dirname, "captions-pre320.html"), "utf8"),
    );
    // The host says which: "words" or "groups", else what it is told the composition is.
    expect(overridesOf({ "data-reveal": "words" }).words).toBe(true);
    expect(overridesOf({ "data-reveal": "groups" }, true).words).toBeUndefined();
    expect(overridesOf({}, true).words).toBe(true);
    expect(overridesOf({}).words).toBeUndefined();
  });
});

describe("names in captions as the cast spells them (323)", () => {
  const cast = castNames("host: Nathan; comedians: Juni, Kira, Rocco, Ben");
  it("reads the names off a run's cast", () => {
    expect(cast).toEqual(["Nathan", "Juni", "Kira", "Rocco", "Ben"]);
    expect(castNames("Juni & Ben and Kira")).toEqual(["Juni", "Ben", "Kira"]);
  });

  it("spells a near name as the cast does, its possessive and punctuation kept", () => {
    expect(spelledAsCast("Junie", cast)).toBe("Juni");
    expect(spelledAsCast("Junie's,", cast)).toBe("Juni's,");
    expect(spelledAsCast("Bean.", cast)).toBe("Ben.");
    expect(spelledAsCast("Natthan", cast)).toBe("Nathan");
    expect(spelledAsCast("JUNI", cast)).toBe("Juni");
  });

  it("leaves a word that is only like a name: not capitalised, another first letter, a short name's letter changed, too far, or a name already", () => {
    for (const word of ["junie", "bean", "Bed", "Kirk", "Juna", "Ian", "Locco", "Bennett", "Kira", "I", "Don't"]) expect(spelledAsCast(word, cast), word).toBe(word);
    expect(spelledAsCast("Junie", [])).toBe("Junie");
    // Below seven letters a name is one edit away at most (325): "Dad" is no David, "Racer" no Rocco.
    for (const word of ["Dad", "Racer", "Davey"]) expect(spelledAsCast(word, ["David", "Rocco"]), word).toBe(word);
    expect(spelledAsCast("Davide", ["David", "Rocco"])).toBe("David");
    expect(spelledAsCast("Rocko", ["David", "Rocco"])).toBe("Rocco");
  });
});

describe("a brought-in project", () => {
  async function bringIn(): Promise<string> {
    const dir = path.join(project, "video", "videos", "concept");
    await mkdir(path.join(dir, "compositions"), { recursive: true });
    const host = (id: string, start: string, duration: number) => `<div id="${id}" data-composition-id="${id}" data-composition-src="compositions/${id}.html" data-start="${start}" data-duration="${duration}" data-track-index="0"></div>`;
    await writeFile(path.join(dir, "index.html"), `<!doctype html><html><body><div id="root" data-composition-id="concept-video" data-start="0" data-duration="14.4" data-width="1920" data-height="1080">${host("weapon", "0", 7)}${host("install", "weapon", 7.4)}</div></body></html>`);
    for (const id of ["weapon", "install"]) await writeFile(path.join(dir, "compositions", `${id}.html`), `<template id="${id}-template"><div data-composition-id="${id}"><div id="${id}-card" class="clip cue" data-cue="caption" data-start="0.5" data-duration="2">Card</div></div></template>`);
    expect((await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" })).statusCode).toBe(201);
    return dir;
  }
  const filesOf = async (dir: string): Promise<Record<string, string>> => {
    const out: Record<string, string> = {};
    for (const f of await readdir(dir, { recursive: true, withFileTypes: true })) if (f.isFile()) out[path.join(f.parentPath, f.name)] = await readFile(path.join(f.parentPath, f.name), "utf8");
    return out;
  };

  it("takes a voice, captions and anchors in the store's copy, never in the producer's own folder", async () => {
    const dir = await bringIn();
    const before = await filesOf(dir);
    await voiced("concept", 4);
    // "Four" at 6 s: the weapon scene runs until it, the install scene starting there.
    const held = await anchor((await ok("GET", "/api/compositions/concept")), { slot: "install", word: "voice:w3" });
    expect(held.shotsInOrder.map((s) => s.slot)).toEqual(["weapon", "install"]);
    near(scene(held, 1).start, 6);
    near(scene(held, 0).seconds, 6);
    const cued = await anchor(held, { slot: "install", id: "install-card", word: "voice:w5" });
    near(scene(cued, 1).elements[0]!.start, 0.8);
    expect(cued.captions!.groups).toHaveLength(2);
    const index = await readFile(path.join(store, "compositions", "concept", "index.html"), "utf8");
    expect(index).toContain('data-track-kind="captions"');
    expect(index).toContain("<audio");
    expect(index).toContain('data-anchor="voice:w3/start+0"');
    // Its shots and scenes are still the producer's: adding one is refused as before.
    expect((await call("POST", "/api/compositions/concept/shots", { shots: [{ producer: "t", shot: "long" }] })).statusCode).toBe(409);
    expect(await filesOf(dir)).toEqual(before);
  });
});

/** `fetch`, answered by the engine through `inject`, so the SDK's own client drives `/mcp` without a socket. */
const injectFetch: FetchLike = async (url, init) => {
  const res = await engine.app.inject({ method: (init?.method ?? "GET") as "GET" | "POST", url: new URL(url).pathname, headers: Object.fromEntries(new Headers(init?.headers).entries()), payload: init?.body as string | undefined });
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
  return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
};

async function mcp(tool: string, args: Record<string, unknown>, write = false): Promise<unknown> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:80/mcp${write ? "/compose" : ""}`), { fetch: injectFetch }));
  try {
    const result = (await client.callTool({ name: tool, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    expect(result.isError ?? false, result.content[0]?.text).toBe(false);
    return JSON.parse(result.content[0]!.text);
  } finally {
    await client.close();
  }
}

describe("an anchor as the timeline lists it", () => {
  const held = { ref: "voice:w4", word: "voice:w4", edge: "start" as const, frames: 0, text: "five", at: 1.25, flag: null };
  it("keeps a word's id, and shows the placeholder of a word that is gone as one that is", () => {
    expect(anchorOf(held as never).word).toBe("voice:w4");
    expect(anchorOf({ ...held, word: `voice:${GONE_WORD}`, text: null, at: null, flag: "missing" } as never)).toMatchObject({ word: "(a word that is gone)", flag: "missing" });
  });
});
