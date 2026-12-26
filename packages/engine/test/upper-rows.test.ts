import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, FramingScene, JobsView, RenderRecord, RenderRequest } from "@homestudio/contract/api";
import { timelineOf } from "@homestudio/contract/hand-edits";
import { decode } from "../src/compositions/audio";
import { filesOf } from "../src/compositions/edits";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Clips in the rows above the main one (editor-by-hand 826): lifted, brought down and deleted together with their sound,
 * played over what is under them in every format, language and export. Each recording is one colour and one tone, so what
 * a picture shows and what is heard says which clip plays.
 */

const LIMIT = 300_000;
const CLIPS = {
  red: { seconds: 4, tone: 400, rgb: [255, 0, 0] },
  blue: { seconds: 2, tone: 900, rgb: [0, 0, 255] },
  lime: { seconds: 1, tone: 1500, rgb: [0, 255, 0] },
  white: { seconds: 1.5, tone: 2100, rgb: [255, 255, 255] },
  yellow: { seconds: 6, tone: 2700, rgb: [255, 255, 0] },
} as const;
type Colour = keyof typeof CLIPS;
const COLOURS = Object.keys(CLIPS) as Colour[];
const EDIT = "/api/compositions/edit";
const media = new Map<Colour, Buffer>();
let engine: Engine;
let store: string;

beforeAll(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "homestudio-upper-rows-"));
  for (const colour of COLOURS) {
    const { seconds, tone } = CLIPS[colour];
    const file = path.join(dir, `${colour}.mp4`);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=${colour}:size=640x360:rate=30:duration=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=${tone}:duration=${seconds}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file]);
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
}, LIMIT);

afterEach(async () => {
  vi.unstubAllEnvs();
  await engine.close();
}, LIMIT);

const send = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const ok = async <T = CompositionDetail>(...call: Parameters<typeof send>) => {
  const res = await send(...call);
  expect(res.statusCode, `${call[0]} ${call[1]}: ${res.body}`).toBeLessThan(300);
  return res.json() as T;
};
/** Undo or redo, and where everything is then. */
const step = async (way: "undo" | "redo") => {
  await ok("POST", `${EDIT}/${way}`);
  return where(await ok("GET", EDIT));
};
/** Everything the composition is, as its history keeps it. */
const files = async () => Object.fromEntries([...(await filesOf(path.join(store, "compositions/edit")))].map(([name, data]) => [name, data.toString("base64")]));
const root = async () => readFile(path.join(store, "compositions/edit/index.html"), "utf8");

/** Where everything is, off the engine's answer; every clip's sound starts, lasts and is cut from its recording as its picture is. */
function where(d: CompositionDetail) {
  const t = timelineOf(d);
  for (const c of [...t.clips, ...(t.above ?? [])]) {
    const sounds = t.sounds.filter((s) => s.clip === c.slot);
    expect(sounds, `${c.slot}'s sound`).toHaveLength(1);
    for (const [a, b] of [[sounds[0]!.start, c.start], [sounds[0]!.duration, c.seconds], [sounds[0]!.from, c.head]] as const) expect(Math.abs(a - b), `${c.slot}'s sound`).toBeLessThan(1 / 30);
  }
  expect(t.sounds).toHaveLength(t.clips.length + (t.above?.length ?? 0));
  // No two sounds on one track at one time.
  for (const s of t.sounds) expect(t.sounds.filter((o) => o !== s && o.track === s.track && o.start < s.start + s.duration - 1 / 30 && s.start < o.start + o.duration - 1 / 30), `with ${s.id}`).toEqual([]);
  return { main: t.clips.map((c) => [c.slot, c.start, c.seconds]), above: (t.above ?? []).map((c) => [c.slot, c.row, c.start, c.seconds, c.over]) };
}
const asMade = { main: [["red", 0, 4], ["blue", 4, 2], ["lime", 6, 1], ["white", 7, 1.5], ["yellow", 8.5, 6]], above: [] };
const lifted = { main: [["red", 0, 4], ["lime", 4, 1], ["yellow", 5, 6]], above: [["blue", 1, 4, 2, "lime"], ["white", 1, 7, 1.5, "yellow"]] };

describe("two clips at once", () => {
  it("are lifted as far apart as they were, over two clips of the main row, their sound with them, as one change", async () => {
    expect(where(await ok("GET", EDIT))).toEqual(asMade);
    const up = await ok("POST", `${EDIT}/lift`, { slots: ["white", "blue"] });
    expect(where(up)).toEqual(lifted);
    expect(up.seconds).toBeCloseTo(11, 2);
    expect(where(await ok("GET", EDIT))).toEqual(lifted);
    expect(await step("undo")).toEqual(asMade);
    expect(await step("redo")).toEqual(lifted);
  }, LIMIT);

  it("go to the row and the moment asked, and to one with room when none is", async () => {
    expect(where(await ok("POST", `${EDIT}/lift`, { slots: ["blue", "white"], row: 3, at: 1.5 })).above).toEqual([["blue", 3, 1.5, 2, "red"], ["white", 3, 4.5, 1.5, "lime"]]);
    expect(where(await ok("POST", `${EDIT}/lift`, { slots: ["lime"], at: 2 })).above).toEqual([["lime", 1, 2, 1, "red"], ["blue", 3, 1.5, 2, "red"], ["white", 3, 4.5, 1.5, "yellow"]]);
  }, LIMIT);

  it("are refused, and nothing changes, when the main row would be left empty, and when they aren't there", async () => {
    await ok("POST", `${EDIT}/lift`, { slots: ["blue"], at: 1 });
    const was = await root();
    for (const [url, body, code] of [
      ["lift", { slots: ["red", "lime", "white", "yellow"] }, 409],
      ["lift", { slots: ["red", "blue"] }, 404],
      ["lift", { slots: ["red"], row: 4 }, 400],
      ["lower", { slots: ["blue", "red"] }, 404],
      ["lower", { slots: ["blue"], before: "gone" }, 404],
    ] as const) expect((await send("POST", `${EDIT}/${url}`, body)).statusCode, JSON.stringify(body)).toBe(code);
    expect(await root()).toBe(was);
  }, LIMIT);

  it("are brought down beside a clip of the main row, or to its end, as one change", async () => {
    await ok("POST", `${EDIT}/lift`, { slots: ["blue", "white"] });
    const down = { main: [["red", 0, 4], ["blue", 4, 2], ["white", 6, 1.5], ["lime", 7.5, 1], ["yellow", 8.5, 6]], above: [] };
    expect(where(await ok("POST", `${EDIT}/lower`, { slots: ["white", "blue"], after: "red" }))).toEqual(down);
    expect(await step("undo")).toEqual(lifted);
    expect(where(await ok("POST", `${EDIT}/lower`, { slots: ["blue", "white"], before: "lime" }))).toEqual(down);
    await ok("POST", `${EDIT}/undo`);
    expect(where(await ok("POST", `${EDIT}/lower`, { slots: ["blue", "white"] })).main).toEqual([["red", 0, 4], ["lime", 4, 1], ["yellow", 5, 6], ["blue", 11, 2], ["white", 13, 1.5]]);
  }, LIMIT);

  it("are deleted, their sound with them, the main row staying where it is, as one change", async () => {
    await ok("POST", `${EDIT}/lift`, { slots: ["blue", "white"] });
    expect(where(await ok("POST", `${EDIT}/delete`, { slots: ["blue", "white"] }))).toEqual({ main: lifted.main, above: [] });
    expect(await root()).not.toMatch(/blue|white/);
    expect(await step("undo")).toEqual(lifted);
  }, LIMIT);
});

describe("clips above edited there", () => {
  const { main } = lifted;
  const post = async (what: string, body: unknown) => where(await ok("POST", `${EDIT}/${what}`, body)).above;
  const put = async (slot: string, what: string, body: unknown) => where(await ok("PUT", `${EDIT}/scenes/${slot}/${what}`, body)).above;

  it("are moved together, trimmed, split, sped up and pasted, their sound with them, each as one change", async () => {
    await ok("POST", `${EDIT}/lift`, { slots: ["blue", "white"] });
    const moved = [["blue", 2, 1, 2, "red"], ["white", 2, 4, 1.5, "lime"]];
    expect(await post("above/move", { slots: ["white", "blue"], at: 1, row: 2 })).toEqual(moved);
    expect(await step("undo")).toEqual(lifted);
    expect(await step("redo")).toEqual({ main, above: moved });

    // A trim of its start leaves its end where it is on the timeline; back out again too.
    expect(await put("white", "head", { head: 0.5 })).toEqual([moved[0], ["white", 2, 4.5, 1, "lime"]]);
    expect(await put("white", "length", { seconds: 0.8 })).toEqual([moved[0], ["white", 2, 4.5, 0.8, "lime"]]);
    expect(await put("white", "head", { head: 0 })).toEqual([moved[0], ["white", 2, 4, 1.3, "lime"]]);
    expect((await step("undo")).above).toEqual([moved[0], ["white", 2, 4.5, 0.8, "lime"]]);
    expect((await step("redo")).above).toEqual([moved[0], ["white", 2, 4, 1.3, "lime"]]);

    const halves = [["white", 2, 4, 0.6, "lime"], ["white-later", 2, 4.6, 0.7, "lime"]];
    expect(await post("scenes/white/split", { at: 0.6, next: "white-later" })).toEqual([moved[0], ...halves]);
    expect((await step("undo")).above).toEqual([moved[0], ["white", 2, 4, 1.3, "lime"]]);
    await step("redo");
    expect(await put("blue", "speed", { rate: 2 })).toEqual([["blue", 2, 1, 1, "red"], ...halves]);
    // The copy keeps the speed; no row is said, so it lies in the lowest with room.
    expect(await post("paste", { clips: [{ slot: "blue", as: "again", start: 8 }] })).toEqual([["again", 1, 8, 1, "yellow"], ["blue", 2, 1, 1, "red"], ...halves]);
    // As many rows apart as they were, and as long.
    expect(await post("above/move", { slots: ["again", "blue"], row: 2 })).toEqual([...halves, ["again", 2, 8, 1, "yellow"], ["blue", 3, 1, 1, "red"]]);
    // HyperFrames is told the row each is in.
    for (const [slot, row] of [["again", 2], ["white-later", 2], ["blue", 3]]) expect(await root()).toMatch(new RegExp(`<div(?=[^>]*data-composition-id="${slot}")(?=[^>]*data-track-index="${row}")`));
    expect(where(await ok("GET", EDIT)).main).toEqual(main);
  }, LIMIT);

  it("stop at the start and the end of the video", async () => {
    await ok("POST", `${EDIT}/lift`, { slots: ["blue"], at: 0.5 });
    await put("blue", "head", { head: 1 });
    // From 1.5 s, let out no further than its own first frame, or than the video's.
    expect(await post("above/move", { slots: ["blue"], at: 0.4 })).toEqual([["blue", 1, 0.4, 1, "red"]]);
    expect(await put("blue", "head", { head: 0 })).toEqual([["blue", 1, 0, 1.4, "red"]]);
    expect(await post("above/move", { slots: ["blue"], at: 500 })).toEqual([["blue", 1, 11.1, 1.4, "yellow"]]);
  }, LIMIT);

  it("go a row up where another clip lies in the row, and are left as they were when what is asked can't be", async () => {
    await ok("POST", `${EDIT}/lift`, { slots: ["blue", "white"], at: 0 });
    // Blue from 0 to 2, white from 3 to 4.5, with its first second trimmed off.
    await put("white", "head", { head: 1 });
    await ok("POST", `${EDIT}/above/move`, { slots: ["white"], at: 2.1 });
    const was = await root();
    for (const [method, url, body, code] of [
      ["POST", "paste", { clips: [{ slot: "red", row: 1 }] }, 400],
      ["POST", "above/move", { slots: ["blue"], row: 4 }, 400],
      ["POST", "above/move", { slots: ["blue", "red"], at: 1 }, 404],
      ["POST", "scenes/blue/split", { at: 2 }, 400],
    ] as const) expect((await send(method, `${EDIT}/${url}`, body)).statusCode, `${url} ${JSON.stringify(body)}`).toBe(code);
    expect(await root()).toBe(was);
    const [blue, white] = [["blue", 1, 0, 2, "red"], ["white", 1, 2.1, 0.5, "red"]];
    const up = async (made: Promise<unknown>, left: unknown) => {
      expect(await made).toEqual(left);
      expect((await step("undo")).above).toEqual([blue, white]);
    };
    // The one put down goes up; of two that meet by a trim or a speed, the later.
    await up(post("above/move", { slots: ["blue"], at: 1 }), [white, ["blue", 2, 1, 2, "red"]]);
    await up(put("white", "head", { head: 0 }), [blue, ["white", 2, 1.1, 1.5, "red"]]);
    await up(put("blue", "speed", { rate: 0.5 }), [["blue", 1, 0, 4, "red"], ["white", 2, 2.1, 0.5, "red"]]);
    await up(post("paste", { clips: [{ slot: "red", as: "over", start: 1, row: 1 }] }), [blue, white, ["over", 2, 1, 4, "red"]]);
    await up(post("lift", { slots: ["lime"], at: 2, row: 1 }), [blue, white, ["lime", 2, 2, 1, "red"]]);
  }, LIMIT);

  it("are pasted in the main row too, and lie above in another composition", async () => {
    await ok("POST", `${EDIT}/lift`, { slots: ["blue"], row: 2, at: 1 });
    const copied = where(await ok("POST", `${EDIT}/paste`, { after: "red", clips: [{ slot: "blue", as: "down" }, { slot: "lime", as: "up", start: 3 }] }));
    expect(copied.main.slice(0, 3)).toEqual([["red", 0, 4], ["down", 4, 2], ["lime", 6, 1]]);
    expect(copied.above).toEqual([["up", 1, 3, 1, "red"], ["blue", 2, 1, 2, "red"]]);
    await ok("POST", "/api/compositions", { name: "other", shots: [], width: 360, height: 640 });
    await ok("POST", "/api/compositions/other/recordings", { recording: "clips/red.mp4" });
    expect(where(await ok("POST", "/api/compositions/other/paste", { from: "edit", clips: [{ slot: "blue", start: 0.5, row: 3 }] }))).toEqual({ main: [["red", 0, 4]], above: [["blue", 3, 0.5, 2, "red"]] });
  }, LIMIT);
});

describe("a clip above", () => {
  it("neither ends nor goes with the clip under it, and keeps its place from the one it starts over", async () => {
    await ok("POST", `${EDIT}/lift`, { slots: ["blue"] });
    expect(where(await ok("PUT", `${EDIT}/scenes/lime/length`, { seconds: 0.5 })).above).toEqual([["blue", 1, 4, 2, "lime"]]);
    expect(where(await ok("PUT", `${EDIT}/order`, { slots: ["lime", "red", "white", "yellow"] })).above).toEqual([["blue", 1, 0, 2, "lime"]]);
    expect(where(await ok("POST", `${EDIT}/delete`, { slots: ["lime"] })).above).toEqual([["blue", 1, 0, 2, "red"]]);
  }, LIMIT);

  it("goes with the clip it starts over, and stays over the same moment when that one is split, cut by a range or deleted, its sound with it", async () => {
    // Over red from 3 to 5, so over lime's first second too.
    const start = where(await ok("POST", `${EDIT}/lift`, { slots: ["blue"], at: 3 }));
    expect(start).toEqual({ main: [["red", 0, 4], ["lime", 4, 1], ["white", 5, 1.5], ["yellow", 6.5, 6]], above: [["blue", 1, 3, 2, "red"]] });
    const cases: [string, "PUT" | "POST", string, unknown, number, string][] = [
      ["moved", "PUT", "order", { slots: ["lime", "red", "white", "yellow"] }, 4, "red"],
      ["split before it", "POST", "scenes/red/split", { at: 2, next: "red-later" }, 3, "red-later"],
      ["split after its start", "POST", "scenes/red/split", { at: 3.5, next: "red-later" }, 3, "red"],
      ["deleted", "POST", "delete", { slots: ["red"] }, 3, "yellow"],
      ["a range before it", "POST", "range/cut", { start: 1, end: 2 }, 2, "red-2"],
      ["a range over its start", "POST", "range/cut", { start: 2.5, end: 3.5 }, 2.5, "red-2"],
      ["a range to the next clip", "POST", "range/cut", { start: 2, end: 4.5 }, 2, "lime"],
      ["a range after its start", "POST", "range/cut", { start: 3.5, end: 6 }, 3, "red"],
      ["a range with its clip whole", "POST", "range/cut", { start: 0, end: 4.5 }, 0, "lime"],
    ];
    for (const [what, method, url, body, at, over] of cases) {
      expect(where(await ok(method, `${EDIT}/${url}`, body)).above, what).toEqual([["blue", 1, at, 2, over]]);
      expect(await step("undo"), what).toEqual(start);
    }
    // Nothing left under its start: over the last clip.
    await ok("POST", `${EDIT}/above/move`, { slots: ["blue"], at: 8 });
    expect(where(await ok("POST", `${EDIT}/delete`, { slots: ["yellow"] }))).toEqual({ main: start.main.slice(0, 3), above: [["blue", 1, 5, 2, "white"]] });
  }, LIMIT);

  it("goes a row up when the main row brings it to another, and an edit that finds the three rows full is refused, nothing changed", async () => {
    await ok("POST", `${EDIT}/lift`, { slots: ["blue"], at: 3 });
    await ok("POST", `${EDIT}/lift`, { slots: ["lime"], at: 5, row: 1 });
    const apart = where(await ok("GET", EDIT));
    expect(apart.above).toEqual([["blue", 1, 3, 2, "red"], ["lime", 1, 5, 1, "white"]]);
    expect(where(await ok("POST", `${EDIT}/range/cut`, { start: 3.2, end: 4.9 })).above).toEqual([["blue", 1, 3, 2, "red"], ["lime", 2, 3.3, 1, "white"]]);
    expect(await step("undo")).toEqual(apart);

    // Three at 1 s, one in each row, and a fourth further on.
    await ok("POST", `${EDIT}/delete`, { slots: ["blue", "lime"] });
    for (const [slot, as] of [["red", "one"], ["white", "two"], ["white", "three"]] as const) await ok("POST", `${EDIT}/paste`, { clips: [{ slot, as, start: 1 }] });
    const full = where(await ok("POST", `${EDIT}/paste`, { clips: [{ slot: "white", as: "fourth", start: 6 }] }));
    expect(full.above).toEqual([["one", 1, 1, 4, "red"], ["fourth", 1, 6, 1.5, "yellow"], ["two", 2, 1, 1.5, "red"], ["three", 3, 1, 1.5, "red"]]);
    const was = await files();
    for (const [method, url, body] of [
      ["POST", "above/move", { slots: ["fourth"], at: 1.5 }],
      ["POST", "above/move", { slots: ["fourth"], at: 1.5, row: 3 }],
      ["POST", "paste", { clips: [{ slot: "white", start: 2 }] }],
      ["POST", "lift", { slots: ["white"], at: 0 }],
      ["POST", "range/cut", { start: 1.2, end: 5.8 }],
      ["PUT", "scenes/red/length", { seconds: 0.2 }],
    ] as const) {
      const res = await send(method, `${EDIT}/${url}`, body);
      expect([res.statusCode, res.body], `${url} ${JSON.stringify(body)}`).toEqual([409, expect.stringMatching(/no row above is free there/)]);
      expect(await files(), url).toEqual(was);
      expect(where(await ok("GET", EDIT)), url).toEqual(full);
    }
    // The history is as it was: the paste is what Undo takes back.
    expect((await step("undo")).above).toEqual(full.above.filter(([slot]) => slot !== "fourth"));
    expect(await step("redo")).toEqual(full);
  }, LIMIT);

  it("paints over the main row, a higher row over a lower one, and the captions over them all", async () => {
    // Red's sound has words, so there are captions.
    const words = ["One", "two", "three"].map((text, i) => ({ id: `w${i}`, text, start: i + 0.2, end: i + 0.6 }));
    const file = (await ok("GET", EDIT)).audio.clips.find((c) => c.clip === "red")!.file;
    await writeFile(path.join(store, "compositions/edit/audio", `${file}.transcript.json`), JSON.stringify({ file, model: "none", seconds: 4, words, silences: [], quiets: [] }));
    await ok("POST", `${EDIT}/lift`, { slots: ["white"], row: 2, at: 4 });
    await ok("POST", `${EDIT}/lift`, { slots: ["blue"], row: 1, at: 4 });
    // HyperFrames paints in the order of the page.
    const hosts = [...(await root()).matchAll(/<div\b[^>]*\bdata-composition-src="[^"]*"[^>]*>/g)].map((m) => /\bdata-composition-id="([^"]+)"/.exec(m[0])![1]!);
    expect(hosts.filter((h) => h in CLIPS)).toEqual(["red", "lime", "yellow", "blue", "white"]);
    expect(hosts.at(-1)).toMatch(/caption/);
  }, LIMIT);

  it("is there in a tall format and in a second language, and is framed as the others are", async () => {
    await ok("POST", `${EDIT}/lift`, { slots: ["blue", "white"] });
    await ok("POST", `${EDIT}/formats`, { width: 360, height: 640 });
    await ok("POST", `${EDIT}/languages`, { language: "es" });
    expect(where(await ok("GET", EDIT))).toEqual(lifted);
    for (const asked of ["format=9x16", "language=es", "format=9x16&language=es"]) {
      const page = await send("GET", `${EDIT}/files/index.html?${asked}`);
      expect(page.statusCode, asked).toBe(200);
      for (const [slot, start, seconds] of [["blue", 4, 2], ["white", 7, 1.5]] as const) {
        const host = new RegExp(`<div\\b[^>]*\\bdata-composition-id="${slot}"[^>]*>`).exec(page.body)?.[0];
        expect(host, `${slot} in ${asked}`).toBeDefined();
        expect(host).toContain(`data-start="${start}"`);
        expect(host).toContain(`data-duration="${seconds}"`);
        const src = /data-composition-src="([^"]+)"/.exec(host!)![1]!;
        const scene = await send("GET", `${EDIT}/files/${src}`);
        expect(scene.statusCode, src).toBe(200);
        expect(scene.body).toContain(`${slot}.mp4`);
        if (asked.includes("9x16")) expect(scene.body).toMatch(/data-width="360"/);
      }
    }
    const framing = await ok<FramingScene[]>("GET", `${EDIT}/framing`);
    expect(framing.map((s) => [s.slot, s.start, s.seconds]).filter(([slot]) => slot === "blue" || slot === "white")).toEqual([["blue", 4, 2], ["white", 7, 1.5]]);
  }, LIMIT);
});

describe("an export", () => {
  /** What is drawn in the middle of the picture at `at` seconds: the nearest of the clips' colours. */
  function colourAt(mp4: string, at: number): Colour {
    const [r, g, b] = [...execFileSync("ffmpeg", ["-v", "error", "-ss", String(at), "-i", mp4, "-frames:v", "1", "-vf", "crop=8:8,scale=1:1,format=rgb24", "-f", "rawvideo", "-"])] as [number, number, number];
    const off = (c: Colour) => Math.hypot(r - CLIPS[c].rgb[0], g - CLIPS[c].rgb[1], b - CLIPS[c].rgb[2]);
    const nearest = COLOURS.reduce((a, c) => (off(c) < off(a) ? c : a));
    expect(off(nearest), `${r},${g},${b} at ${at} s`).toBeLessThan(80);
    return nearest;
  }
  /** Whose tones sound in the quarter second from `at`. */
  async function heardAt(mp4: string, at: number): Promise<Colour[]> {
    const RATE = 8000;
    const samples = await decode("ffmpeg", mp4, RATE, at, 0.25);
    const power = (hz: number) => {
      let [re, im] = [0, 0];
      samples.forEach((s, i) => { re += s * Math.cos((2 * Math.PI * hz * i) / RATE); im += s * Math.sin((2 * Math.PI * hz * i) / RATE); });
      return Math.hypot(re, im) / samples.length;
    };
    return COLOURS.filter((c) => power(CLIPS[c].tone) > 0.005);
  }

  it("shows and plays the clip above in the middle of its stretch, and the main row before and after: whole, a range, one begun inside it, and tall in a second language", async () => {
    // The HyperFrames CLI's package cache and browser live in the real home.
    vi.stubEnv("HOME", userInfo().homedir);
    await ok("POST", `${EDIT}/lift`, { slots: ["blue"], at: 3 });
    // Red to 4, lime to 5, white to 6.5, yellow after; blue from 3 to 5 over red and lime.
    await ok("POST", `${EDIT}/formats`, { width: 360, height: 640 });
    await ok("POST", `${EDIT}/languages`, { language: "es" });
    const asked = [
      { formats: ["16x9"], languages: ["en"], label: "whole" },
      { formats: ["16x9"], languages: ["en"], label: "range", range: { from: 2, to: 6 } },
      { formats: ["16x9"], languages: ["en"], label: "inside", range: { from: 4.2, to: 6 } },
      { formats: ["9x16"], languages: ["es"], label: "tall" },
    ] satisfies Partial<RenderRequest>[];
    for (const more of asked) await ok("POST", "/api/renders", { composition: "edit", quality: "draft", requestedBy: "ui", ...more });
    const ended = await vi.waitFor(
      async () => {
        const jobs = (await ok<JobsView>("GET", "/api/jobs")).ended.filter((j) => j.kind === "render");
        expect(jobs).toHaveLength(4);
        return jobs;
      },
      { timeout: 240_000, interval: 500 },
    );
    expect(ended.map((j) => [j.state, j.error])).toEqual(ended.map(() => ["done", null]));
    const done = await ok<RenderRecord[]>("GET", "/api/renders?composition=edit");
    const files = (label: string) => done.filter((r) => r.label === label).map((r) => path.join(store, "renders/edit", r.format ?? "", r.id, r.file ?? "render.mp4"));
    const sees = (mp4: string, at: number[]) => at.map((s) => colourAt(mp4, s));
    for (const mp4 of [...files("whole"), ...files("tall")]) {
      expect(sees(mp4, [2.8, 3.2, 4, 4.8, 5.2, 7]), mp4).toEqual(["red", "blue", "blue", "blue", "white", "yellow"]);
      expect(await heardAt(mp4, 2)).toEqual(["red"]);
      expect(await heardAt(mp4, 3.5)).toEqual(["red", "blue"]);
      expect(await heardAt(mp4, 4.5)).toEqual(["blue", "lime"]);
      expect(await heardAt(mp4, 5.5)).toEqual(["white"]);
    }
    const range = files("range")[0]!;
    expect(sees(range, [0.8, 1.2, 2, 2.8, 3.2])).toEqual(["red", "blue", "blue", "blue", "white"]);
    expect(await heardAt(range, 1.5)).toEqual(["red", "blue"]);
    expect(sees(files("inside")[0]!, [0.2, 0.6, 1])).toEqual(["blue", "blue", "white"]);
  }, LIMIT);
});
