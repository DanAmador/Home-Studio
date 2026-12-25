import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, CompositionLines } from "@homestudio/contract/api";
import { captionsHtml, groupCaptions, overridesOf } from "../src/compositions/captions";
import { languageScene } from "../src/compositions/languages";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * The caption track speaks every language too (speaks-languages 404, ADR 0008): each group, known by its first word's id,
 * is a line; its words in another language sit on the caption host and show whole for the group's time in that language's
 * root. Needs ffmpeg on PATH.
 */

/** "One two three." from 0 s, "Four five six seven." from 2 s. */
const WORDS = [
  { id: "w0", text: "One", start: 0, end: 0.3 },
  { id: "w1", text: "two", start: 0.4, end: 0.7 },
  { id: "w2", text: "three.", start: 0.8, end: 1.1 },
  { id: "w3", text: "Four", start: 2.0, end: 2.3 },
  { id: "w4", text: "five", start: 2.4, end: 2.7 },
  { id: "w5", text: "six", start: 2.8, end: 3.1 },
  { id: "w6", text: "seven.", start: 3.2, end: 3.5 },
];

describe("the language pass over the caption track", () => {
  const words = WORDS.map((w) => ({ ...w, id: `voice:${w.id}` }));
  const html = (host: Record<string, string>) => {
    const o = overridesOf(host);
    return captionsHtml(groupCaptions(words, o), words, o, { width: 1920, height: 1080 }, 5);
  };

  it("shows a group's words in the language whole, its own words where it has none, and its own language as it was", () => {
    const own = html({});
    const both = html({ "data-caption-lines-es": JSON.stringify({ "voice:w0": 'Uno "dos" <tres>' }) });
    expect(both).toContain('<span class="caption-line" data-text-es="Uno &quot;dos&quot; &lt;tres&gt;">');
    // Nothing kept in a language: the file as it always was.
    expect(own).not.toContain("data-text-");
    const es = languageScene(both, "es", "en");
    expect(es).toMatch(/<div class="caption-group" id="captions-cg-0"[^>]*><span class="caption-line"[^>]*>Uno &quot;dos&quot; &lt;tres&gt;<\/span><\/div>/);
    // The second group has no Spanish: it plays its own words, word by word as before.
    expect(es).toMatch(/id="captions-cg-1"[^>]*><span class="caption-line"><span class="word" data-word="voice:w3"/);
    // The group keeps its own times.
    expect(es).toContain('id="captions-cg-0" data-in="0" data-out=');
    expect(languageScene(both, "en", "en")).toBe(both);
    expect(languageScene(own, "es", "en")).toBe(own);
  });
});

let engine: Engine;
let store: string;
let sounds: string;

beforeAll(async () => {
  sounds = path.join(path.dirname(await makeStore()), "sounds");
  await mkdir(sounds, { recursive: true });
  const gate = "if(lt(t,1.2),lt(mod(t,0.4),0.3),if(between(t,2,3.6),lt(mod(t-2,0.4),0.3),0))";
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=5:c=pink:a=0.5:r=48000", "-af", `asetnsamples=480,volume='${gate}':eval=frame`, "-ac", "1", path.join(sounds, "voice.wav")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  const dir = path.join(made.shots, "long");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 150 })));
  await writeFile(path.join(dir, "clip.mp4"), "0123456789");
  await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 150 }, (_, frame) => ({ frame }))));
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: WORDS }) });
});

afterEach(async () => engine.close());

type Method = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";
const call = (method: Method, url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const ok = async (method: Method, url: string, payload?: unknown, headers?: Record<string, string>) => {
  const res = await call(method, url, payload, headers);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as CompositionDetail;
};
const folder = () => path.join(store, "compositions", "mix");
const voiceLines = async () => ((await call("GET", "/api/compositions/mix/lines")).json() as CompositionLines).lines.filter((l) => l.kind === "voice");

/** Two 5 s scenes and the voice from 4 s, transcribed: "One two three." at 4 s, "Four five six seven." at 6 s. */
async function voiced(): Promise<CompositionDetail> {
  await ok("POST", "/api/compositions", { name: "mix", shots: [{ producer: "t", shot: "long" }, { producer: "t", shot: "long" }] });
  await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { voice: true });
  await ok("POST", "/api/compositions/mix/audio/files?name=voice.wav&track=1&start=4", await readFile(path.join(sounds, "voice.wav")), { "content-type": "audio/wav" });
  for (let i = 0; i < 200; i++) {
    const d = await ok("GET", "/api/compositions/mix");
    if (d.audio.files.find((f) => f.file === "voice.wav")?.transcript.state === "done") return d;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("The transcript never settled.");
}

describe("a caption track in several languages", () => {
  it("lists each group as a voice line, sets its words in Spanish on the host, and the Spanish root shows them whole at the group's times", async () => {
    const d = await voiced();
    await ok("POST", "/api/compositions/mix/languages", { language: "es" });
    const lines = await voiceLines();
    expect(lines.map((l) => [l.src, l.id, l.label, l.text, l.missing])).toEqual([
      ["compositions/captions.html", "voice:w0", "Voice 0:03", { en: "One two three." }, ["es"]],
      ["compositions/captions.html", "voice:w3", "Voice 0:05", { en: "Four five six seven." }, ["es"]],
    ]);
    expect(lines[0]!.at).toBe(d.captions!.groups[0]!.start);
    expect(((await call("GET", "/api/compositions/mix/lines")).json() as CompositionLines).missing).toEqual({ es: 2 });

    // Its own words are the voice's: set where the captions are.
    expect((await call("PUT", "/api/compositions/mix/lines", { src: lines[0]!.src, id: lines[0]!.id, language: "en", text: "Uno" })).statusCode).toBe(409);
    expect((await call("PUT", "/api/compositions/mix/lines", { src: lines[0]!.src, id: "voice:w1", language: "es", text: "Dos" })).statusCode).toBe(404);
    const set = await call("PUT", "/api/compositions/mix/lines", { src: lines[0]!.src, id: lines[0]!.id, language: "es", text: "Uno, dos, tres." });
    expect(set.statusCode, set.body).toBe(200);
    const index = await readFile(path.join(folder(), "index.html"), "utf8");
    expect(/<div[^>]*data-track-kind="captions"[^>]*>/.exec(index)![0]).toContain('data-caption-lines-es="{&quot;voice:w0&quot;:&quot;Uno, dos, tres.&quot;}"');
    const own = await readFile(path.join(folder(), "compositions", "captions.html"), "utf8");
    expect(own).toContain('<span class="caption-line" data-text-es="Uno, dos, tres.">');
    expect((await voiceLines()).map((l) => [l.text, l.missing])).toEqual([
      [{ en: "One two three.", es: "Uno, dos, tres." }, []],
      [{ en: "Four five six seven." }, ["es"]],
    ]);
    // The captions' groups and times are the same in both.
    expect(((await ok("GET", "/api/compositions/mix")).captions!.groups).map((g) => [g.start, g.end])).toEqual(d.captions!.groups.map((g) => [g.start, g.end]));

    const es = await call("GET", "/api/compositions/mix/files/index.html?language=es");
    expect(es.statusCode, es.body).toBe(200);
    expect(es.body).toContain('data-composition-src="homestudio-made/formats/16x9.es/compositions/captions.html"');
    const copy = await readFile(path.join(folder(), "homestudio-made", "formats", "16x9.es", "compositions", "captions.html"), "utf8");
    expect(copy).toMatch(new RegExp(`id="captions-cg-0" data-in="${d.captions!.groups[0]!.start}" data-out="${d.captions!.groups[0]!.end}"><span class="caption-line"[^>]*>Uno, dos, tres\\.</span></div>`));
    expect(copy).toContain('data-word="voice:w3"');
    expect((await call("GET", "/api/compositions/mix/files/index.html?format=16x9&language=en")).body).toContain('data-composition-src="compositions/captions.html"');

    // A tall format in Spanish plays its own copy of the track, in Spanish.
    await ok("POST", "/api/compositions/mix/formats", { width: 1080, height: 1920 });
    expect((await call("GET", "/api/compositions/mix/files/index.html?format=9x16&language=es")).statusCode).toBe(200);
    expect(await readFile(path.join(folder(), "homestudio-made", "formats", "9x16.es", "compositions", "captions.html"), "utf8")).toContain(">Uno, dos, tres.</span>");

    // "" takes the Spanish away, one change; Undo brings it back.
    expect((await call("PUT", "/api/compositions/mix/lines", { src: lines[0]!.src, id: lines[0]!.id, language: "es", text: "" })).statusCode).toBe(200);
    expect(await readFile(path.join(folder(), "index.html"), "utf8")).not.toContain("data-caption-lines-es");
    expect(await readFile(path.join(folder(), "compositions", "captions.html"), "utf8")).not.toContain("data-text-es");
    await ok("POST", "/api/compositions/mix/undo");
    expect((await voiceLines())[0]!.text).toEqual({ en: "One two three.", es: "Uno, dos, tres." });
  }, 60_000);

  it("loses a group's words in a language when the group is broken again at another word, and keeps them when it comes back", async () => {
    await voiced();
    await ok("POST", "/api/compositions/mix/languages", { language: "es" });
    const [first] = await voiceLines();
    await ok("PUT", "/api/compositions/mix/lines", { src: first!.src, id: first!.id, language: "es", text: "Uno dos tres." });
    // Broken at "two": the group from it starts at another word, and has no Spanish.
    await ok("PATCH", "/api/compositions/mix/captions", { breaks: { "voice:w1": true } });
    const broken = await voiceLines();
    expect(broken.map((l) => [l.id, l.missing])).toEqual([
      ["voice:w0", []],
      ["voice:w1", ["es"]],
      ["voice:w3", ["es"]],
    ]);
    // "One" now, but its Spanish was written for "One two three.": flagged as changed (405); the group with none is missing, not changed.
    expect(broken.map((l) => l.stale)).toEqual([["es"], [], []]);
    await ok("PATCH", "/api/compositions/mix/captions", { breaks: { "voice:w1": false } });
    expect((await voiceLines()).map((l) => [l.id, l.stale])).toEqual([["voice:w0", []], ["voice:w3", []]]);
  }, 60_000);

  it("lists a group whose words changed since it was translated, and reads a translation with no record of its source as current (405)", async () => {
    await voiced();
    await ok("POST", "/api/compositions/mix/languages", { language: "es" });
    const [first, second] = await voiceLines();
    await ok("PUT", "/api/compositions/mix/lines", { src: first!.src, id: first!.id, language: "es", text: "Uno dos tres." });
    await ok("PUT", "/api/compositions/mix/lines", { src: second!.src, id: second!.id, language: "es", text: "Cuatro." });
    expect((await voiceLines()).map((l) => l.stale)).toEqual([[], []]);
    // A word added to the first group: its Spanish is flagged, the other's is not.
    await ok("PATCH", "/api/compositions/mix/captions", { text: { "voice:w2": "three and four." } });
    expect((await voiceLines()).map((l) => l.stale)).toEqual([["es"], []]);
    // Translated again, it is current.
    await ok("PUT", "/api/compositions/mix/lines", { src: first!.src, id: first!.id, language: "es", text: "Uno dos tres y cuatro." });
    expect((await voiceLines()).map((l) => l.stale)).toEqual([[], []]);
    // A translation written before the source was kept has none to differ from.
    const file = path.join(folder(), "index.html");
    await writeFile(file, (await readFile(file, "utf8")).replace(/ data-caption-from-es="[^"]*"/, ""));
    await ok("PATCH", "/api/compositions/mix/captions", { text: { "voice:w2": "three." } });
    expect((await voiceLines()).map((l) => [l.text.es !== undefined, l.stale])).toEqual([[true, []], [true, []]]);
  }, 60_000);
});
