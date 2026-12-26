import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, NarrationBrief } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { soundPlay } from "@homestudio/contract/sound";
import { decode } from "../src/compositions/audio";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A clip let out as far as its video goes has its sound there too (editor-by-hand 822): two seconds of a minute's recording are
 * added, which keeps the sound of those and two either side, and each end is let out by ten. Each second `n` of the recording
 * beeps at a pitch of its own (400 + 20n Hz) and says "Beepn.", so sound from the wrong second is caught. The words are the
 * library's own transcript of the recording, and the sound is what its `voiceTo` cut.
 */

const SECONDS = 60;
const BEEP = 0.4;
const REC = "clips/tones.mp4";
const pitch = (n: number) => 400 + 20 * n;

let engine: Engine;
let store: string;
let tones: Buffer;
let heard: string[];

beforeAll(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "homestudio-sound-window-"));
  const sound = `aevalsrc=0.5*sin(2*PI*(400+20*floor(t))*t)*between(mod(t\\,1)\\,${BEEP}\\,0.6):s=48000:d=${SECONDS}`;
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=black:size=160x90:rate=30:duration=${SECONDS}`, "-f", "lavfi", "-i", sound, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(dir, "tones.mp4")]);
  tones = await readFile(path.join(dir, "tones.mp4"));
  await rm(dir, { recursive: true });
}, 60_000);

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  heard = [];
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({
    config,
    adapters: { fake: { create: () => fake } },
    commitOf: async () => null,
    transcriber: async (file) => {
      heard.push(file);
      return { model: "none", words: Array.from({ length: SECONDS }, (_, i) => ({ id: `w${i}`, text: `Beep${i}.`, start: i + BEEP, end: i + 0.6 })) };
    },
  });
  await ok("POST", "/api/library/recordings?folder=clips&name=tones.mp4", tones, { "content-type": "video/mp4" });
  await vi.waitFor(async () => expect((await engine.app.inject({ method: "GET", url: `/api/library/recordings/${REC}/transcript` })).statusCode).toBe(200), 20_000);
  await ok("POST", "/api/compositions", { name: "edit", shots: [], width: 160, height: 90 });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await engine.close();
});

const send = (method: "GET" | "PUT" | "POST" | "PATCH", url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const ok = async <T = CompositionDetail>(...call: Parameters<typeof send>) => {
  const res = await send(...call);
  expect(res.statusCode, `${call[0]} ${call[1]}: ${res.body}`).toBeLessThan(300);
  return res.json() as T;
};

const EDIT = "/api/compositions/edit";
const add = () => ok("POST", `${EDIT}/recordings`, { recording: REC, span: { from: 29, to: 31 } });
const head = (seconds: number, slot = "tones") => ok("PUT", `${EDIT}/scenes/${slot}/head`, { head: seconds });
const length = (seconds: number, slot = "tones") => ok("PUT", `${EDIT}/scenes/${slot}/length`, { seconds });
const undo = async () => (await ok<{ composition: CompositionDetail }>("POST", `${EDIT}/undo`)).composition;

/** The pitch heard over a beep's middle, from how often the sound crosses zero there. */
function pitchAt(samples: Float32Array, at: number, seconds: number): number {
  const part = samples.subarray(Math.round(at * 8000), Math.round((at + seconds) * 8000));
  let crossed = 0;
  for (let i = 1; i < part.length; i++) if (part[i - 1]! < 0 !== part[i]! < 0) crossed++;
  return part.length < 100 ? 0 : (crossed / 2) * (8000 / part.length);
}

/** Fails unless every second the picture shows is heard at its own pitch and said, when it is shown; gives those seconds. */
async function inStep(): Promise<number[]> {
  const d = await ok("GET", EDIT);
  const said = (await ok<NarrationBrief>("GET", `${EDIT}/narration`)).voices.flatMap((v) => v.words);
  const files = new Map<string, Float32Array>();
  for (const c of d.audio.clips) files.set(c.file, await decode("ffmpeg", path.join(store, "compositions/edit/audio", c.file), 8000));
  const shown: number[] = [];
  for (const l of placedLeaves(d.shotsInOrder)) {
    const rate = l.rate || 1;
    for (let n = Math.max(0, Math.ceil(l.head - BEEP)); n + 0.6 <= l.head + l.seconds * rate + 1e-3; n++) {
      shown.push(n);
      const at = l.start + (n + BEEP - l.head) / rate;
      const sounds = d.audio.clips.map((c) => ({ c, play: soundPlay(c) })).filter(({ c, play }) => at >= c.start - 1e-3 && play.second(at) < play.to);
      expect(sounds, `sounds at ${at}, where second ${n} is shown`).toHaveLength(1);
      const { c, play } = sounds[0]!;
      expect(Math.abs(pitchAt(files.get(c.file)!, play.second(at) + 0.03, 0.14) - pitch(n)), `second ${n}'s pitch`).toBeLessThan(9);
      const word = said.filter((w) => w.text === `Beep${n}.`);
      expect(word.map((w) => w.id.split(":")[1]), `Beep${n}.`).toEqual([`w${n}`]);
      expect(Math.abs(word[0]!.start - at), `Beep${n}. said at ${word[0]!.start}, shown at ${at}`).toBeLessThan(0.05);
    }
  }
  expect(said).toHaveLength(shown.length);
  return shown;
}

const from = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);

/** Every file of the composition with what is in it, but what is made again from its sound. */
async function files(): Promise<Record<string, string>> {
  const dir = path.join(store, "compositions/edit");
  const out: Record<string, string> = {};
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || e.name.endsWith(".peaks.json")) continue;
    const at = path.join(e.parentPath, e.name);
    out[path.relative(dir, at)] = createHash("sha256").update(await readFile(at)).digest("hex");
  }
  return out;
}

describe("a clip let out past the sound it was added with", () => {
  it("has its sound and its words all the way at both ends, and one Undo each takes it back", async () => {
    const added = await add();
    expect(await inStep()).toEqual([29, 30]);
    const early = await head(19);
    expect(early.audio.clips[0]!.id).toBe(added.audio.clips[0]!.id);
    expect(await inStep()).toEqual(from(19, 31));
    const late = await length(22);
    expect(await inStep()).toEqual(from(19, 41));
    expect(late.audio.clips).toHaveLength(1);
    expect(late.audio.clips[0]).toMatchObject({ id: added.audio.clips[0]!.id, start: 0, duration: 22 });
    // The words came with the recording's: nothing was heard again.
    expect(heard).toHaveLength(1);

    expect((await undo()).audio.clips).toEqual(early.audio.clips);
    expect(await inStep()).toEqual(from(19, 31));
    expect((await undo()).audio.clips).toEqual(added.audio.clips);
    expect(await inStep()).toEqual([29, 30]);
  }, 60_000);

  it("is let out no further than its video, and at another speed, and as half of a split", async () => {
    await add();
    await ok("PUT", `${EDIT}/scenes/tones/speed`, { rate: 2 });
    await head(20);
    expect(await inStep()).toEqual(from(20, 31));
    await length(500);
    expect(await inStep()).toEqual(from(20, 60));
    await head(0);
    expect(await inStep()).toEqual(from(0, 60));
    await undo();
    await undo();

    // Split at 25 s of the film; the first half let out over what the second plays, then the second to its own.
    const split = await ok("POST", `${EDIT}/scenes/tones/split`, { at: 2.5 });
    const [first, second] = placedLeaves(split.shotsInOrder).map((l) => l.slot);
    await length(4.5, second);
    const d = await head(10, first);
    expect(placedLeaves(d.shotsInOrder).map((l) => [l.head, l.head + l.seconds * 2])).toEqual([[10, 25], [25, 34]]);
    expect(await inStep()).toEqual(from(10, 34));
  }, 60_000);

  it("keeps a word corrected by hand", async () => {
    const clip = (await add()).audio.clips[0]!;
    await ok("PATCH", `${EDIT}/audio/files/${clip.file}/transcript/words/w30`, { text: "Thirty." });
    await head(19);
    await length(14);
    const words = (await ok<NarrationBrief>("GET", `${EDIT}/narration`)).voices.flatMap((v) => v.words);
    expect(words.map((w) => w.text)).toEqual([...from(19, 30).map((n) => `Beep${n}.`), "Thirty.", "Beep31.", "Beep32."]);
    expect(words.at(-3)).toMatchObject({ id: `${clip.id}:w30`, heard: "Beep30." });
  }, 60_000);

  it("is refused with a plain reason once the recording is gone, and nothing changes", async () => {
    const added = await add();
    const kept = path.join(store, "library", REC);
    await rename(kept, `${kept}.away`);
    expect(existsSync(kept)).toBe(false);
    // The answer now says the recording is gone, and that the kept sound ends where the clip can: nothing else of the sound changed.
    const gone = (await ok("GET", EDIT)).audio.clips;
    expect(gone).toEqual(added.audio.clips.map((c) => ({ ...c, recordingGone: true, footageSeconds: expect.closeTo(33, 1) })));
    const was = await files();
    for (const [what, body] of [["head", { head: 19 }], ["length", { seconds: 12 }]] as const) {
      const res = await send("PUT", `${EDIT}/scenes/tones/${what}`, body);
      expect(res.statusCode, res.body).toBe(409);
      expect((res.json() as { message: string }).message).toBe(`${REC} isn't in the library any more, and only its sound from 27 s to 33 s was kept: the clip can't be let out past that.`);
      expect(await files()).toEqual(was);
      expect((await ok("GET", EDIT)).audio.clips).toEqual(gone);
    }
    // What the kept sound covers still can be.
    await head(27);
    await length(6);
    expect(await inStep()).toEqual(from(27, 33));
  }, 60_000);
});
