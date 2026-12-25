import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, Cue } from "@homestudio/contract/api";
import { Compositions, startsOf } from "../src/compositions/compositions";
import { cueHtml, cueOfElement, cueOfMark } from "../src/compositions/cues";
import type { EditEntry } from "../src/compositions/edits";
import { resolveConfig } from "../src/config";
import { landedShot } from "../src/variations";
import { createEngine, type Engine } from "../src/server";
import { Store } from "../src/store";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, mark } from "./fixtures";

// A busy machine (CI runners, a render beside it) stretches an engine start and its lint through npx; a hang still fails.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

/** Fastify's `inject` sends `host: localhost:80`. */
const INJECT_PORT = 80;

let engine: Engine;
let store: string;
let project: string;
let fake: FakeProducer;
let shots: string;

/** The fake producer describes the range recipe, checks everything, and films by writing a shot folder. */
function fakeDescribe() {
  fake.describe = async () => ({ contract: "1", producer: "t", commit: null, recipes: [{ name: "range", about: "a range", needs: { ui: false, stage: null }, aliases: ["shooting-range"], parameters: [{ name: "seconds", type: { kind: "number" } }, { name: "fireAt", type: { kind: "times" } }] }], valueTypes: [] }) as never;
  fake.catalog = async () => ({ contract: "1", producer: "t", commit: null, entries: [] }) as never;
  fake.filmAnswer = async (r) => {
    await mkdir(r.folder, { recursive: true });
    const manifest = { recipe: "range", parameters: r.parameters, commit: "def", fps: 30, width: 1920, height: 1080, frames: 3, filmedAt: "2026-10-05T12:00:00.000Z" };
    await writeFile(path.join(r.folder, "manifest.json"), JSON.stringify(manifest));
    await writeFile(path.join(r.folder, "data.json"), "[]");
    await writeFile(path.join(r.folder, "clip.mp4"), "new clip");
    return { state: "done", folder: r.folder, manifest } as never;
  };
}

beforeEach(async () => {
  const made = await makeProducer();
  project = made.project;
  shots = made.shots;
  store = await makeStore();
  const config = resolveConfig({ port: INJECT_PORT, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {
    HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg",
  });
  fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const make = async (shots = ["alpha", "exp/a"]) => (await call("POST", "/api/compositions", { name: "first", shots: shots.map((shot) => ({ producer: "t", shot })) })).json() as CompositionDetail;

describe("a mark as a cue", () => {
  it("goes into an element and comes back the same", () => {
    const cue = cueOfMark(mark({ id: "m1", kind: "zoom", target: "p1", textAt: { x: 0.2, y: 0.8 }, text: "On <it>" }) as never, "alpha", { from: 15, to: 45 }, 30);
    expect(cue).toMatchObject({ id: "alpha-m1", start: 0.5, duration: 1, target: "p1", mark: "m1" });
    const html = cueHtml(cue);
    expect(html).toContain('class="clip cue" data-cue="zoom" data-start="0.5" data-duration="1"');
    expect(html).toContain("On &lt;it&gt;");
    const attrs = Object.fromEntries([...html.matchAll(/([a-z-]+)="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));
    expect(cueOfElement(attrs, "On <it>")).toEqual(cue);
  });
});

describe("compositions", () => {
  it("are a HyperFrames project made from shots: one sub-composition each, end to end, playing the shots where they are kept", async () => {
    const made = await make();
    expect(made).toMatchObject({ name: "first", width: 1920, height: 1080, shots: 2, src: "/api/compositions/first/files/index.html" });
    expect(made.shotsInOrder.map((s) => [s.slot, s.start, s.marksChanged])).toEqual([
      ["alpha", 0, false],
      ["a", made.shotsInOrder[0]!.seconds, false],
    ]);
    const dir = path.join(store, "compositions", "first");
    for (const f of ["index.html", "composition.json", "compositions/alpha.html", "shots/alpha/data.js", ".hyper/gsap.min.js", ".hyper/homestudio-cues.js"]) {
      expect(existsSync(path.join(dir, f)), f).toBe(true);
    }
    // A reference, not a copy (ADR 0005): the scene points at the producer's shot, and its folder holds no clip.
    expect(existsSync(path.join(dir, "shots", "alpha", "clip.mp4"))).toBe(false);
    expect(await readFile(path.join(dir, "compositions", "alpha.html"), "utf8")).toContain('<video id="alpha-footage" src="refs/shots/t/alpha/clip.mp4"');
    expect(await readFile(path.join(dir, "compositions", "a.html"), "utf8")).toContain('src="refs/shots/t/exp/a/clip.mp4"');
    const index = await readFile(path.join(dir, "index.html"), "utf8");
    expect(index).toContain('data-composition-src="compositions/alpha.html"');
    // Every slot takes the composition's size, whatever its shot's.
    const sized = (await call("POST", "/api/compositions", { name: "tall", width: 1080, height: 1920, shots: [{ producer: "t", shot: "alpha" }] })).json() as CompositionDetail;
    expect(sized).toMatchObject({ width: 1080, height: 1920 });
    expect(await readFile(path.join(store, "compositions", "tall", "compositions", "alpha.html"), "utf8")).toContain('data-width="1080" data-height="1920"');
    expect((await call("GET", "/api/compositions")).json()).toMatchObject([{ name: "first", shots: 2 }, { name: "tall", shots: 1 }]);
    expect((await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(409);
    expect((await call("POST", "/api/compositions", { name: "Not ok", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions", { name: "nope", shots: [{ producer: "t", shot: "no-manifest" }] })).statusCode).toBe(404);
  });

  it("take a name once: of two made, copied or brought in under one name at the same time, one is made and the other refused", async () => {
    const body = { name: "twice", shots: [{ producer: "t", shot: "alpha" }] };
    const made = await Promise.all([call("POST", "/api/compositions", body), call("POST", "/api/compositions", body)]);
    expect(made.map((r) => r.statusCode).sort()).toEqual([201, 409]);

    const copies = await Promise.all([1, 2].map(() => call("POST", "/api/compositions/twice/copy", { to: "twice-tall", width: 1080, height: 1920 })));
    expect(copies.map((r) => r.statusCode).sort()).toEqual([201, 409]);

    const dir = path.join(project, "video", "videos", "once");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "index.html"), `<!doctype html><html><body><div id="root" data-composition-id="once" data-duration="1" data-width="1920" data-height="1080"></div></body></html>`);
    const brought = await Promise.all([1, 2].map(() => call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/once" })));
    expect(brought.map((r) => r.statusCode).sort()).toEqual([201, 409]);

    // One that couldn't be made leaves its name free.
    expect((await call("POST", "/api/compositions", { name: "later", shots: [{ producer: "t", shot: "no-manifest" }] })).statusCode).toBe(404);
    expect(existsSync(path.join(store, "compositions", "later"))).toBe(false);
    expect((await call("POST", "/api/compositions/nope/copy", { to: "later", width: 1080, height: 1920 })).statusCode).toBe(404);
    expect((await call("POST", "/api/compositions", { name: "later", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
  });

  it("copy a shot's marks in as cues, a pinned event's only where its page placed it", async () => {
    await call("PUT", "/api/marks", {
      producer: "t",
      shot: "alpha",
      marks: [mark({ id: "z1", pin: { type: "range", from: 3, to: 9 } }), mark({ id: "e1", kind: "caption", pin: { type: "event", event: "hit:p1#1", before: 0, after: 0 } })],
    });
    const made = (await call("POST", "/api/compositions", { name: "marked", shots: [{ producer: "t", shot: "alpha" }] })).json() as CompositionDetail;
    expect(made.shotsInOrder[0]!.cues.map((c) => [c.id, c.kind, c.start])).toEqual([
      ["alpha-z1", "zoom", 0.1],
      ["alpha-e1", "caption", 0],
    ]);
    const html = await readFile(path.join(store, "compositions", "marked", "compositions", "alpha.html"), "utf8");
    expect(html).toMatch(/id="alpha-e1"[^>]*data-hidden/);

    await call("PUT", "/api/marks", { producer: "t", shot: "alpha", marks: [mark({ id: "z1", pin: { type: "range", from: 6, to: 12 } })] });
    const changed = (await call("GET", "/api/compositions/marked")).json() as CompositionDetail;
    expect(changed.shotsInOrder[0]!.marksChanged).toBe(true);
    const again = (await call("POST", "/api/compositions/marked/shots/alpha/marks", {})).json() as CompositionDetail;
    expect(again.shotsInOrder[0]!.cues.map((c) => [c.id, c.start])).toEqual([["alpha-z1", 0.2]]);
    expect(again.shotsInOrder[0]!.marksChanged).toBe(false);
  });

  it("add, move and remove shots, keeping them end to end", async () => {
    await make();
    const added = (await call("POST", "/api/compositions/first/shots", { shots: [{ producer: "t", shot: "exp/b" }, { producer: "t", shot: "alpha" }] })).json() as CompositionDetail;
    expect(added.shotsInOrder.map((s) => s.slot)).toEqual(["alpha", "a", "b", "alpha-2"]);
    const moved = (await call("POST", "/api/compositions/first/shots/alpha-2/move", { to: 0 })).json() as CompositionDetail;
    expect(moved.shotsInOrder.map((s) => s.slot)).toEqual(["alpha-2", "alpha", "a", "b"]);
    const each = moved.shotsInOrder[0]!.seconds;
    expect(moved.shotsInOrder.map((s) => s.start)).toEqual([0, each, 2 * each, 3 * each].map((n) => Math.round(n * 1000) / 1000));
    const removed = (await call("DELETE", "/api/compositions/first/shots/a")).json() as CompositionDetail;
    expect(removed.shotsInOrder.map((s) => s.slot)).toEqual(["alpha-2", "alpha", "b"]);
    expect(removed.seconds).toBeCloseTo(3 * each, 3);
  });

  it("add, change and remove a cue in a shot's sub-composition, through the SDK", async () => {
    await make();
    const cue: Cue = { id: "alpha-c1", kind: "caption", start: 1, duration: 2, text: "Here", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null };
    const added = (await call("PUT", "/api/compositions/first/cues", { slot: "alpha", cue })).json() as CompositionDetail;
    expect(added.shotsInOrder[0]!.cues).toEqual([cue]);
    const changed = (await call("PUT", "/api/compositions/first/cues", { slot: "alpha", cue: { ...cue, text: "There", start: 1.5, textAt: "top" } })).json() as CompositionDetail;
    expect(changed.shotsInOrder[0]!.cues[0]).toMatchObject({ text: "There", start: 1.5, textAt: "top" });
    const gone = (await call("DELETE", "/api/compositions/first/cues?slot=alpha&id=alpha-c1")).json() as CompositionDetail;
    expect(gone.shotsInOrder[0]!.cues).toEqual([]);
    expect((await call("DELETE", "/api/compositions/first/cues?slot=alpha&id=nope")).statusCode).toBe(404);
  });

  it("serve what a scene refers to from where it is kept, each in its own root", async () => {
    await make();
    const clip = await call("GET", "/api/compositions/first/files/refs/shots/t/alpha/clip.mp4");
    expect(clip.statusCode).toBe(200);
    expect(clip.rawPayload.toString()).toBe("0123456789");
    expect((await call("GET", "/api/compositions/first/files/refs/shots/t/exp/a/clip.mp4")).statusCode).toBe(200);
    // Another composition's file, and the library's.
    await mkdir(path.join(store, "library", "devlog"), { recursive: true });
    await writeFile(path.join(store, "library", "devlog", "voice.txt"), "voice");
    expect((await call("GET", "/api/compositions/first/files/refs/library/devlog/voice.txt")).rawPayload.toString()).toBe("voice");
    await call("POST", "/api/compositions", { name: "second", shots: [{ producer: "t", shot: "alpha" }] });
    expect((await call("GET", "/api/compositions/first/files/refs/composition/second/index.html")).statusCode).toBe(200);
    // Never out of its root.
    for (const url of ["refs/shots/t/..%2F..%2Fpackage.json", "refs/shots/nobody/alpha/clip.mp4", "refs/library/..%2Fcompositions%2Ffirst%2Fcomposition.json", "refs/composition/..%2Ffirst/index.html", "refs/shots/t/alpha/nothing.mp4", "refs/other/x"]) {
      expect((await call("GET", `/api/compositions/first/files/${url}`)).statusCode, url).toBe(404);
    }
  });

  it("made before references keep playing their own copied clip: found, served and trimmed as before", async () => {
    await make(["alpha"]);
    const dir = path.join(store, "compositions", "first");
    const scene = path.join(dir, "compositions", "alpha.html");
    await writeFile(scene, (await readFile(scene, "utf8")).replace("refs/shots/t/alpha/clip.mp4", "shots/alpha/clip.mp4"));
    expect(((await call("GET", "/api/compositions/first")).json() as CompositionDetail).footage[0]).toMatchObject({ shot: "alpha", present: false });
    await writeFile(path.join(dir, "shots", "alpha", "clip.mp4"), "own copy");
    expect(((await call("GET", "/api/compositions/first")).json() as CompositionDetail).footage[0]).toMatchObject({ shot: "alpha", present: true });
    expect((await call("GET", "/api/compositions/first/files/shots/alpha/clip.mp4")).body).toBe("own copy");
    const trimmed = await call("PUT", "/api/compositions/first/scenes/alpha/head", { head: 0.01 });
    expect(trimmed.statusCode).toBe(200);
    expect(await readFile(scene, "utf8")).toMatch(/src="shots\/alpha\/clip\.mp4"[^>]*data-media-start="0\.01"/);
  });

  it("copy at another size, keeping the shots and cues", async () => {
    await make();
    const tall = (await call("POST", "/api/compositions/first/copy", { to: "first-tall", width: 1080, height: 1920 })).json() as CompositionDetail;
    expect(tall).toMatchObject({ name: "first-tall", width: 1080, height: 1920, shots: 2 });
    const index = await readFile(path.join(store, "compositions", "first-tall", "index.html"), "utf8");
    expect(index).toContain('data-composition-id="first-tall"');
    expect(index).toContain('window.__timelines["first-tall"]');
    expect(index).toContain("window.__timelines = window.__timelines || {};");
    expect(tall.title).toBe(`${(await call("GET", "/api/compositions/first")).json().title} (copy)`);
  });

  it("delete into the store's trash, off the list, and refuse what isn't one", async () => {
    await make();
    expect((await call("DELETE", "/api/compositions/first")).statusCode).toBe(204);
    expect((await call("GET", "/api/compositions/first")).statusCode).toBe(404);
    expect((await call("GET", "/api/compositions")).json().map((c: { name: string }) => c.name)).not.toContain("first");
    const trashed = await readdir(path.join(store, ".trash", "compositions"));
    expect(trashed.some((d) => d.startsWith("first-"))).toBe(true);
    expect((await call("DELETE", "/api/compositions/first")).statusCode).toBe(404);
    expect((await call("DELETE", "/api/compositions/..%2Fx")).statusCode).toBe(400);
  });

  it("serve their files to the player, and nothing outside their folder", async () => {
    await make();
    const index = await call("GET", "/api/compositions/first/files/index.html");
    expect(index.statusCode).toBe(200);
    expect(index.headers["content-type"]).toContain("text/html");
    expect((await call("GET", "/api/compositions/first/files/shots/alpha/data.js")).statusCode).toBe(200);
    expect((await call("GET", "/api/compositions/first/files/..%2F..%2F.gitignore")).statusCode).toBe(404);
    expect((await call("GET", "/api/compositions/none/files/index.html")).statusCode).toBe(404);
  });
});

describe("what a composition is for (title, about, language, meta)", () => {
  const index = () => readFile(path.join(store, "compositions", "first", "index.html"), "utf8");

  it("is asked when it's made and kept in its own HyperFrames file: <title>, <html lang> and the description", async () => {
    const res = await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }], title: "Pick & play <fast>", about: "Shows how a step is picked and played, for the docs.", language: "de" });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ title: "Pick & play <fast>", about: "Shows how a step is picked and played, for the docs.", language: "de", meta: {} });
    const html = await index();
    expect(html).toContain('<html lang="de">');
    expect(html).toContain("<title>Pick &amp; play &lt;fast&gt;</title>");
    expect(html).toContain('<meta name="description" content="Shows how a step is picked and played, for the docs.">');
    expect((await call("GET", "/api/compositions")).json()).toEqual([expect.objectContaining({ name: "first", title: "Pick & play <fast>", about: "Shows how a step is picked and played, for the docs." })]);
  });

  it("is its name, nothing, English and no meta when nothing is said", async () => {
    expect(await make(["alpha"])).toMatchObject({ title: "first", about: "", language: "en", meta: {} });
  });

  it("changes, meta replaced whole as <meta name=\"meta:<key>\">, and survives an edit of its shots", async () => {
    await make(["alpha"]);
    const res = await call("PATCH", "/api/compositions/first", { about: "A 20 s teaser for TikTok.", language: "es-MX", meta: { product: "composer", channel: "tiktok" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ title: "first", about: "A 20 s teaser for TikTok.", language: "es-MX", meta: { product: "composer", channel: "tiktok" } });
    await call("PATCH", "/api/compositions/first", { title: "The teaser", meta: { channel: "youtube" } });
    await call("POST", "/api/compositions/first/shots", { shots: [{ producer: "t", shot: "exp/a" }] });
    const read = (await call("GET", "/api/compositions/first")).json() as CompositionDetail;
    expect(read).toMatchObject({ title: "The teaser", about: "A 20 s teaser for TikTok.", language: "es-MX", meta: { channel: "youtube" } });
    const html = await index();
    expect(html).toContain('<meta name="meta:channel" content="youtube">');
    expect(html).not.toContain("meta:product");
  });

  it("names the producers its footage comes from; an empty one keeps the producer it was made under as meta:producer", async () => {
    await make(["alpha", "exp/a"]);
    const empty = await call("POST", "/api/compositions", { name: "intro", shots: [], width: 1080, height: 1920, producer: "t" });
    expect(empty.statusCode).toBe(201);
    expect(empty.json()).toMatchObject({ producers: ["t"], meta: { producer: "t" } });
    expect(await readFile(path.join(store, "compositions", "intro", "index.html"), "utf8")).toContain('<meta name="meta:producer" content="t">');
    await call("POST", "/api/compositions", { name: "loose", shots: [], width: 1080, height: 1920 });
    expect(((await call("GET", "/api/compositions")).json() as { name: string; producers: string[] }[]).map((c) => [c.name, c.producers])).toEqual([
      ["first", ["t"]],
      ["intro", ["t"]],
      ["loose", []],
    ]);
    expect((await call("POST", "/api/compositions", { name: "elsewhere", shots: [], width: 1080, height: 1920, producer: "nobody" })).statusCode).toBe(400);
  });

  it("refuses a language that isn't a language tag, or meta keys it can't keep", async () => {
    await make(["alpha"]);
    expect((await call("PATCH", "/api/compositions/first", { language: "not a tag" })).statusCode).toBe(400);
    expect((await call("PATCH", "/api/compositions/first", { meta: { "two words": "x" } })).statusCode).toBe(400);
    expect((await call("GET", "/api/compositions/first")).json()).toMatchObject({ language: "en", meta: {} });
  });
});

describe("a clip's copy (title, what it shows)", () => {
  const takeManifest = (over: Record<string, unknown>) => writeFile(path.join(shots, "alpha", "manifest.json"), JSON.stringify({ recipe: "range", parameters: {}, commit: "abc", fps: 30, width: 1920, height: 1080, frames: 3, filmedAt: "2026-10-05T10:00:00.000Z", ...over }));

  it("defaults to what the shot's manifest says, and a scene may say its own over it", async () => {
    await takeManifest({ about: "Explorer tour of the composer.", clip: { name: "pick-and-play", title: "Pick and play" } });
    const made = await make(["alpha", "exp/a"]);
    expect(made.shotsInOrder.map((s) => [s.slot, s.copy])).toEqual([
      ["alpha", { title: "Pick and play", about: "Explorer tour of the composer." }],
      ["a", { title: null, about: null }],
    ]);

    const res = await call("PUT", "/api/compositions/first/scenes/alpha/copy", { title: "Pick a step, play it" });
    expect(res.statusCode).toBe(200);
    const alpha = (res.json() as CompositionDetail).shotsInOrder[0]!;
    expect(alpha.copy).toEqual({ title: "Pick a step, play it", about: "Explorer tour of the composer." });
    expect(alpha.copyOf).toEqual({ shot: { title: "Pick and play", about: "Explorer tour of the composer." }, scene: { title: "Pick a step, play it", about: null } });
    expect(await readFile(path.join(store, "compositions", "first", "index.html"), "utf8")).toContain('data-clip-title="Pick a step, play it"');

    const cleared = (await call("PUT", "/api/compositions/first/scenes/alpha/copy", { title: null, about: "Only the third step." })).json() as CompositionDetail;
    expect(cleared.shotsInOrder[0]!.copy).toEqual({ title: "Pick and play", about: "Only the third step." });
    expect((await call("PUT", "/api/compositions/first/scenes/nope/copy", { title: "x" })).statusCode).toBe(404);
  });

  it("takes a clip's name for its title when it has no title of its own", async () => {
    await takeManifest({ clip: { name: "Open the composer" } });
    expect((await make(["alpha"])).shotsInOrder[0]!.copy).toEqual({ title: "Open the composer", about: null });
  });
});

describe("startsOf", () => {
  it("reads a number as seconds, and a clip's id as when that clip ends, give or take an offset", () => {
    const startOf = startsOf([
      { id: "a", "data-start": "0", "data-duration": "7" },
      { id: "b", "data-start": "a", "data-duration": "7.4" },
      { id: "c", "data-start": "b - 0.4", "data-duration": "8" },
      { id: "d", "data-start": "c + 1", "data-duration": "2" },
      { id: "loop", "data-start": "loop", "data-duration": "1" },
    ]);
    expect(["a", "b", "c", "d", "loop", "missing"].map(startOf)).toEqual([0, 7, 14, 23, 0, 0]);
  });
});

describe("a scene's length", () => {
  it("trims a scene's end, or lets it out up to its footage's end, the scenes after it following", async () => {
    const made = await make();
    const [first, second] = made.shotsInOrder;
    const shorter = (await call("PUT", `/api/compositions/first/scenes/${first!.slot}/length`, { seconds: first!.seconds / 2 })).json() as CompositionDetail;
    expect(shorter.shotsInOrder[0]!.seconds).toBeCloseTo(first!.seconds / 2, 3);
    expect(shorter.shotsInOrder[1]!.start).toBeCloseTo(first!.seconds / 2, 3);
    const longer = (await call("PUT", `/api/compositions/first/scenes/${first!.slot}/length`, { seconds: 999 })).json() as CompositionDetail;
    expect(longer.shotsInOrder[0]!.seconds).toBeLessThanOrEqual(first!.seconds + 0.001);
    expect(longer.seconds).toBeCloseTo(longer.shotsInOrder[0]!.seconds + second!.seconds, 3);
    expect((await call("PUT", "/api/compositions/first/scenes/nope/length", { seconds: 1 })).statusCode).toBe(404);
  });
});

describe("undo", () => {
  const cue = (id: string, text: string) => ({ id, kind: "caption", start: 0.5, duration: 1, text, target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null });

  it("takes back a composition's changes one by one, each as a change of its own, down to how it was made", async () => {
    const made = await make();
    const slot = made.shotsInOrder[0]!.slot;
    expect((await call("GET", "/api/compositions/first/undo")).json()).toEqual({ next: null });
    await call("PUT", "/api/compositions/first/cues", { slot, cue: cue(`${slot}-one`, "One") });
    await call("PUT", "/api/compositions/first/cues", { slot, cue: cue(`${slot}-two`, "Two") });
    const ids = (d: CompositionDetail) => d.shotsInOrder[0]!.elements.map((e) => e.id).filter((id) => id.endsWith("-one") || id.endsWith("-two"));

    expect(((await call("GET", "/api/compositions/first/undo")).json() as { next: string }).next).toContain(`cue ${slot}-two`);
    const first = await call("POST", "/api/compositions/first/undo");
    expect(first.statusCode).toBe(200);
    expect(ids((first.json() as { composition: CompositionDetail }).composition)).toEqual([`${slot}-one`]);
    const second = await call("POST", "/api/compositions/first/undo");
    expect(ids((second.json() as { composition: CompositionDetail }).composition)).toEqual([]);
    expect((await call("POST", "/api/compositions/first/undo")).statusCode).toBe(409);
    // The undos are entries of the edit log too, each naming the edit it took back: nothing was lost.
    const log = (await readFile(path.join(store, "compositions", "first", "edits.jsonl"), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as EditEntry);
    expect(log.map((e) => e.kind)).toEqual(["edit", "edit", "edit", "undo", "undo"]);
    expect(log.slice(3)).toEqual([
      expect.objectContaining({ label: expect.stringContaining(`cue ${slot}-two`), of: log[2]!.id }),
      expect.objectContaining({ label: expect.stringContaining(`cue ${slot}-one`), of: log[1]!.id }),
    ]);
    // And Redo brings them back, the first undone first.
    const redone = await call("POST", "/api/compositions/first/redo");
    expect(ids((redone.json() as { composition: CompositionDetail }).composition)).toEqual([`${slot}-one`]);
  });
});

describe("a project brought in from a producer", () => {
  /** A HyperFrames project as a game writes one: scenes after one another, each loading its shot's data from .hyper/shots/. */
  async function writeProject(rel: string) {
    const dir = path.join(project, rel);
    await mkdir(path.join(dir, "compositions"), { recursive: true });
    await mkdir(path.join(dir, "node_modules", "junk"), { recursive: true });
    const host = (id: string, start: string, duration: number) => `<div id="${id}" data-composition-id="${id}" data-composition-src="compositions/${id}.html" data-start="${start}" data-duration="${duration}" data-track-index="0"></div>`;
    await writeFile(
      path.join(dir, "index.html"),
      `<!doctype html><html><body><div id="root" data-composition-id="concept-video" data-start="0" data-duration="14.4" data-width="1920" data-height="1080">${host("weapon", "0", 7)}${host("install", "weapon", 7.4)}</div></body></html>`,
    );
    for (const [id, shot] of [["weapon", "forge-circuit"], ["install", "forge-install"]]) {
      await writeFile(path.join(dir, "compositions", `${id}.html`), `<template id="${id}-template"><div data-composition-id="${id}"><script src=".hyper/shots/${shot}.js"></script></div></template>`);
    }
    return dir;
  }

  it("is copied in as it is, without node_modules, with its scenes read from its root and where it came from", async () => {
    await writeProject("video/videos/concept");
    const res = await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    expect(res.statusCode).toBe(201);
    const made = res.json() as CompositionDetail;
    expect(made).toMatchObject({ name: "concept", seconds: 14.4, source: { producer: "t", path: "video/videos/concept" } });
    expect(made.shotsInOrder.map((s) => [s.slot, s.shot, s.start, s.seconds])).toEqual([
      ["weapon", "forge-circuit", 0, 7],
      ["install", "forge-install", 7, 7.4],
    ]);
    const dir = path.join(store, "compositions", "concept");
    expect([existsSync(path.join(dir, "index.html")), existsSync(path.join(dir, "node_modules"))]).toEqual([true, false]);
    expect((await call("GET", "/api/compositions")).json()).toMatchObject([{ name: "concept", shots: 2 }]);
  });

  it("isn't taken for one made here, adopted or not, and nor is a composition that holds it (editor-by-hand 817)", async () => {
    await writeProject("video/videos/concept");
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    for (const name of ["mine", "holder"]) expect((await call("POST", "/api/compositions", { name, shots: [], width: 1920, height: 1080 })).statusCode).toBe(201);
    const direct = new Compositions(new Store(store), () => null, { marks: async () => [] } as never);
    const made = (name: string) => direct.madeHere(name);
    expect([await made("mine"), await made("concept"), await made("nowhere")]).toEqual([true, false, false]);
    // What a run links in while it renders a composition that holds another.
    await mkdir(path.join(store, "compositions", "holder", "refs", "composition", "mine"), { recursive: true });
    expect(await made("holder")).toBe(true);
    await mkdir(path.join(store, "compositions", "holder", "refs", "composition", "concept"), { recursive: true });
    expect(await made("holder")).toBe(false);
    await call("POST", "/api/compositions/concept/adopt");
    expect(await made("concept")).toBe(false);
  });

  it("is adopted in place on asking: its scenes authored scenes, edited like any other, one change Undo takes back", async () => {
    await writeProject("video/videos/concept");
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    const res = await call("POST", "/api/compositions/concept/adopt");
    expect(res.statusCode, res.body).toBe(200);
    const adopted = res.json() as CompositionDetail;
    expect(adopted.source).toBeNull();
    expect(adopted.producers).toEqual(["t"]);
    expect(adopted.shotsInOrder.map((s) => [s.slot, s.authored, s.start, s.seconds])).toEqual([
      ["weapon", true, 0, 7],
      ["install", true, 7, 7.4],
    ]);
    // HomeStudio's now: a shot goes in, and the scenes' own files are read as they are.
    expect((await call("POST", "/api/compositions/concept/shots", { shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(200);
    expect(((await call("GET", "/api/compositions/concept/scenes/weapon/html")).json() as { authored: boolean; html: string }).html).toContain("forge-circuit");
    // Twice is refused; and Undo, twice, gives it back as it was brought in.
    expect((await call("POST", "/api/compositions/concept/undo")).statusCode).toBe(200);
    expect((await call("POST", "/api/compositions/concept/adopt")).statusCode).toBe(409);
    expect((await call("POST", "/api/compositions/concept/undo")).statusCode).toBe(200);
    expect(((await call("GET", "/api/compositions/concept")).json() as CompositionDetail).source).toMatchObject({ producer: "t" });
  });

  it("is adopted with its scenes as its root plays them now, and isn't when one runs into the next", async () => {
    const dir = await writeProject("video/videos/concept");
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    // Lengthened since it was brought in, the next scene timed after it: adopted as it plays now.
    const index = path.join(store, "compositions", "concept", "index.html");
    await writeFile(index, (await readFile(index, "utf8")).replace('data-duration="7"', 'data-duration="8"').replace('data-duration="14.4"', 'data-duration="15.4"'));
    const res = await call("POST", "/api/compositions/concept/adopt");
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as CompositionDetail).shotsInOrder.map((s) => [s.slot, s.start, s.seconds])).toEqual([
      ["weapon", 0, 8],
      ["install", 8, 7.4],
    ]);
    void dir;
  });

  it("isn't adopted when its scenes don't play one after another", async () => {
    const dir = await writeProject("video/videos/concept");
    await writeFile(path.join(dir, "index.html"), (await readFile(path.join(dir, "index.html"), "utf8")).replace('data-start="weapon"', 'data-start="8"'));
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    const res = await call("POST", "/api/compositions/concept/adopt");
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain("one after another");
    // One running into the next (a scene lengthened, the next starting where it did) is refused too.
    await writeFile(path.join(store, "compositions", "concept", "index.html"), (await readFile(path.join(dir, "index.html"), "utf8")).replace('data-start="8"', 'data-start="7"').replace('data-duration="7"', 'data-duration="8"'));
    expect((await call("POST", "/api/compositions/concept/adopt")).statusCode).toBe(409);
  });

  it("isn't edited by HomeStudio: its shots, cues and copies answer 409", async () => {
    await writeProject("video/videos/concept");
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    expect((await call("POST", "/api/compositions/concept/shots", { shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(409);
    expect((await call("DELETE", "/api/compositions/concept/shots/weapon")).statusCode).toBe(409);
    expect((await call("POST", "/api/compositions/concept/copy", { to: "concept-tall", width: 1080, height: 1920 })).statusCode).toBe(409);
  });

  it("shows every cue element by its own properties, and edits, copies and removes one in the store's copy only", async () => {
    const dir = await writeProject("video/videos/concept");
    const scene = `<template id="weapon-template"><div data-composition-id="weapon"><script src=".hyper/shots/forge-circuit.js"></script>`
      + `<div id="weapon-ring" class="clip cue" data-cue="ring" data-target="rail-primary,cell-lash" data-label="Moments" data-pad="24" data-start="0.6" data-duration="1.3"></div>`
      + `<div id="weapon-caption" class="clip cue sk-caption" data-cue="caption" data-place="low" data-start="0.3" data-duration="6"><span class="sk-kicker">Your gun</span><span class="sk-title">Wired</span></div>`
      + `</div></template>`;
    await writeFile(path.join(dir, "compositions", "weapon.html"), scene);
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    const read = (await call("GET", "/api/compositions/concept")).json() as CompositionDetail;
    const weapon = read.shotsInOrder.find((s) => s.slot === "weapon")!;
    expect(weapon.elements).toEqual([
      { id: "weapon-ring", kind: "ring", start: 0.6, duration: 1.3, props: { target: "rail-primary,cell-lash", label: "Moments", pad: "24" }, words: [{ part: null, text: "" }], native: false },
      { id: "weapon-caption", kind: "caption", start: 0.3, duration: 6, props: { place: "low" }, words: [{ part: "sk-kicker", text: "Your gun" }, { part: "sk-title", text: "Wired" }], native: true },
    ]);

    const edited = await call("PATCH", "/api/compositions/concept/elements", { slot: "weapon", id: "weapon-ring", start: 1, props: { label: "Moments, not buttons", pad: null, ease: "0.7" } });
    expect(edited.statusCode).toBe(200);
    const ring = (edited.json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "weapon")!.elements[0]!;
    expect(ring).toMatchObject({ start: 1, duration: 1.3, props: { target: "rail-primary,cell-lash", label: "Moments, not buttons", ease: "0.7" } });
    expect(ring.props.pad).toBeUndefined();

    const titled = await call("PATCH", "/api/compositions/concept/elements", { slot: "weapon", id: "weapon-caption", words: [{ part: "sk-title", text: "Wired too" }] });
    expect((titled.json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "weapon")!.elements[1]!.words).toEqual([{ part: "sk-kicker", text: "Your gun" }, { part: "sk-title", text: "Wired too" }]);

    const copied = await call("POST", "/api/compositions/concept/elements/copy", { slot: "weapon", id: "weapon-caption", start: 4 });
    expect(copied.statusCode).toBe(201);
    const after = (copied.json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "weapon")!.elements;
    const byId = new Map(after.map((e) => [e.id, e]));
    expect([...byId.keys()].sort()).toEqual(["weapon-caption", "weapon-caption-2", "weapon-ring"]);
    expect(byId.get("weapon-caption-2")).toMatchObject({ start: 4, duration: 6, props: { place: "low" }, words: byId.get("weapon-caption")!.words });

    const removed = await call("DELETE", "/api/compositions/concept/elements?slot=weapon&id=weapon-ring");
    expect((removed.json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "weapon")!.elements.map((e) => e.id).sort()).toEqual(["weapon-caption", "weapon-caption-2"]);
    expect(await readFile(path.join(dir, "compositions", "weapon.html"), "utf8")).toBe(scene);
  });

  it("declares a scene's variables on its root and keeps its values on its host", async () => {
    await writeProject("video/videos/concept");
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    const declared = [
      { id: "item", type: "enum", label: "Item", default: "Pistol", options: [{ value: "Pistol", label: "Pistol" }, { value: "Revolver", label: "Revolver" }] },
      { id: "seconds", type: "number", label: "Seconds", default: 6, min: 1, max: 20, unit: "s" },
    ];
    const set = await call("PUT", "/api/compositions/concept/variables", { slot: "weapon", declared, values: { item: "Revolver", seconds: 7 } });
    expect(set.statusCode).toBe(200);
    const weapon = (set.json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "weapon")!;
    expect(weapon.variables).toEqual(declared);
    expect(weapon.values).toEqual({ item: "Revolver", seconds: 7 });
    expect((set.json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "install")!.values).toEqual({});

    // Declarations are replaced whole; a null value is taken away and the rest stay.
    const again = await call("PUT", "/api/compositions/concept/variables", { slot: "weapon", declared: [declared[1]], values: { item: null } });
    const after = (again.json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "weapon")!;
    expect(after.variables.map((v) => v.id)).toEqual(["seconds"]);
    expect(after.values).toEqual({ seconds: 7 });
    const index = await readFile(path.join(store, "compositions", "concept", "index.html"), "utf8");
    expect(index).toContain('data-variable-values="{&quot;seconds&quot;:7}"');
    // index.html written through the SDK carries data-hf-id before each host's id: the scenes keep their names.
    expect(((await call("GET", "/api/compositions/concept/framing")).json() as { slot: string }[]).map((sc) => sc.slot)).toEqual(["weapon", "install"]);
  });

  it("writes the variables of a scene its files added since it was brought in, in the file its host loads", async () => {
    await writeProject("video/videos/concept");
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    const dir = path.join(store, "compositions", "concept");
    // Claude adds a scene to the copy, in a file named apart from its id: HomeStudio never noted it.
    await writeFile(path.join(dir, "compositions", "the-graph.html"), `<template id="graph-template"><div data-composition-id="graph"><script>window.__timelines["graph"] = null;</script></div></template>`);
    const index = await readFile(path.join(dir, "index.html"), "utf8");
    await writeFile(path.join(dir, "index.html"), index.replace("</div></body>", `<div id="graph" data-composition-id="graph" data-composition-src="compositions/the-graph.html" data-start="install" data-duration="10" data-track-index="0"></div></div></body>`));
    const beat = { id: "e2_recoil", type: "number", label: "Recoil", default: 3, unit: "s" };
    const set = await call("PUT", "/api/compositions/concept/variables", { slot: "graph", declared: [beat], values: { e2_recoil: 4.5 } });
    expect(set.statusCode).toBe(200);
    const graph = (set.json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "graph")!;
    expect([graph.variables, graph.values]).toEqual([[beat], { e2_recoil: 4.5 }]);
    expect(await readFile(path.join(dir, "compositions", "the-graph.html"), "utf8")).toContain("data-composition-variables");
    expect(existsSync(path.join(dir, "compositions", "graph.html"))).toBe(false);
  });

  it("refuses variables it can't write", async () => {
    await writeProject("video/videos/concept");
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    expect((await call("PUT", "/api/compositions/concept/variables", { slot: "weapon", declared: [{ id: "9lives", type: "number", label: "x", default: 1 }] })).statusCode).toBe(400);
    expect((await call("PUT", "/api/compositions/concept/variables", { slot: "weapon", declared: [{ id: "pick", type: "enum", label: "x", default: "a" }] })).statusCode).toBe(400);
    expect((await call("PUT", "/api/compositions/concept/variables", { slot: "nope", values: { a: 1 } })).statusCode).toBe(404);
  });

  it("shows the scenes its index.html plays now, one added or taken out in its files too", async () => {
    await writeProject("video/videos/concept");
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    const dir = path.join(store, "compositions", "concept");
    // Claude, say, puts an intro first and takes the weapon scene out, editing the files.
    await writeFile(path.join(dir, "compositions", "intro.html"), `<template id="intro-template"><div data-composition-id="intro"><script src=".hyper/shots/cover-intro.js"></script></div></template>`);
    const index = await readFile(path.join(dir, "index.html"), "utf8");
    await writeFile(
      path.join(dir, "index.html"),
      index
        .replace(/<div id="weapon"[^>]*><\/div>/, `<div id="intro" data-composition-id="intro" data-composition-src="compositions/intro.html" data-start="0" data-duration="10" data-track-index="0"></div>`)
        .replace('data-start="weapon"', 'data-start="intro"'),
    );
    for (const shot of ["forge-circuit", "forge-install", "cover-intro"]) {
      await mkdir(path.join(dir, ".hyper", "shots"), { recursive: true });
      await writeFile(path.join(dir, ".hyper", "shots", `${shot}.js`), `(window.__hyperShots ??= {})["${shot}"] = {"manifest":{},"rows":[]};\n`);
    }
    const detail = (await call("GET", "/api/compositions/concept")).json() as CompositionDetail;
    expect(detail.shotsInOrder.map((s) => [s.slot, s.shot, s.start, s.seconds])).toEqual([
      ["intro", "cover-intro", 0, 10],
      ["install", "forge-install", 10, 7.4],
    ]);
    // The footage is what its scenes load now: the weapon scene's shot left with it.
    expect(detail.footage.map((f) => f.shot)).toEqual(["cover-intro", "forge-install"]);
  });

  it("trims a brought-in scene's host, the scenes timed after it moving with it", async () => {
    await writeProject("video/videos/concept");
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    const res = await call("PUT", "/api/compositions/concept/scenes/weapon/length", { seconds: 4 });
    expect(res.statusCode).toBe(200);
    const detail = res.json() as CompositionDetail;
    expect(detail.shotsInOrder.map((s) => [s.slot, s.start, s.seconds])).toEqual([
      ["weapon", 0, 4],
      ["install", 4, 7.4],
    ]);
    expect(detail.seconds).toBe(11.4);
  });

  /**
   * A project whose hosts load files named apart from their scenes: `hook` plays `compositions/the-hook.html`,
   * where its clip starts 2 s in and a ring is cued. Its shot records 3 s at 30 fps.
   */
  async function writeNamedApart() {
    const dir = path.join(project, "video", "videos", "named");
    await mkdir(path.join(dir, "compositions"), { recursive: true });
    await mkdir(path.join(dir, ".hyper", "shots"), { recursive: true });
    await writeFile(path.join(dir, "index.html"), `<!doctype html><html><body><div id="root" data-composition-id="named" data-start="0" data-duration="5" data-width="1920" data-height="1080"><div id="hook" data-composition-id="hook" data-composition-src="compositions/the-hook.html" data-start="0" data-duration="5" data-track-index="0"></div></div></body></html>`);
    await writeFile(
      path.join(dir, "compositions", "the-hook.html"),
      `<template id="hook-template"><div data-composition-id="hook"><script src=".hyper/shots/bullet-plain.js"></script>`
        + `<video id="hook-film" src="shots/bullet-plain/clip.mp4" data-start="0" data-media-start="2" data-duration="5"></video>`
        + `<div id="hook-ring" class="clip cue" data-cue="ring" data-start="0.5" data-duration="1"></div></div></template>`,
    );
    const rows = Array.from({ length: 90 }, (_, frame) => ({ frame }));
    await writeFile(path.join(dir, ".hyper", "shots", "bullet-plain.js"), `(window.__hyperShots ??= {})["bullet-plain"] = ${JSON.stringify({ manifest: { fps: 30, recipe: "range" }, rows })};\n`);
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/named" });
    return path.join(store, "compositions", "named");
  }

  it("reads a scene's footage from the file its host loads, so its trim and length hold to the clip", async () => {
    await writeNamedApart();
    const data = await call("GET", "/api/compositions/named/scenes/hook/data");
    expect(data.statusCode).toBe(200);
    expect(data.json()).toMatchObject({ slot: "hook", shot: "bullet-plain", fps: 30, clipOffset: 2 });
    // 3 s recorded, 2 s in: 1 s of footage is left to play.
    const trimmed = await call("PUT", "/api/compositions/named/scenes/hook/length", { seconds: 4 });
    expect((trimmed.json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "hook")!.seconds).toBe(1);
  });

  it("edits, copies and removes a cue element in the file its host loads, a scene added since it was brought in too", async () => {
    const dir = await writeNamedApart();
    expect((await call("PATCH", "/api/compositions/named/elements", { slot: "hook", id: "hook-ring", start: 1 })).statusCode).toBe(200);
    expect((await call("POST", "/api/compositions/named/elements/copy", { slot: "hook", id: "hook-ring", start: 3 })).statusCode).toBe(201);
    expect((await call("DELETE", "/api/compositions/named/elements?slot=hook&id=hook-ring")).statusCode).toBe(200);
    expect(await readFile(path.join(dir, "compositions", "the-hook.html"), "utf8")).toContain('id="hook-ring-2"');

    // Claude adds a scene to the copy, in a file named apart from its id: HomeStudio never noted it.
    await writeFile(path.join(dir, "compositions", "the-graph.html"), `<template id="graph-template"><div data-composition-id="graph"><div id="graph-caption" class="clip cue" data-cue="caption" data-start="0" data-duration="2">Hits</div></div></template>`);
    const index = await readFile(path.join(dir, "index.html"), "utf8");
    await writeFile(path.join(dir, "index.html"), index.replace("</div></body>", `<div id="graph" data-composition-id="graph" data-composition-src="compositions/the-graph.html" data-start="hook" data-duration="2" data-track-index="0"></div></div></body>`));
    const edited = await call("PATCH", "/api/compositions/named/elements", { slot: "graph", id: "graph-caption", words: [{ part: null, text: "Every hit" }] });
    expect(edited.statusCode).toBe(200);
    expect((edited.json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "graph")!.elements[0]!.words).toEqual([{ part: null, text: "Every hit" }]);
    expect((await call("POST", "/api/compositions/named/elements/copy", { slot: "graph", id: "graph-caption" })).statusCode).toBe(201);
    expect((await call("DELETE", "/api/compositions/named/elements?slot=graph&id=graph-caption")).statusCode).toBe(200);
    expect(existsSync(path.join(dir, "compositions", "graph.html"))).toBe(false);
  });

  it("refuses an element edit it can't make", async () => {
    await writeProject("video/videos/concept");
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    expect((await call("PATCH", "/api/compositions/concept/elements", { slot: "weapon", id: "nope", start: 1 })).statusCode).toBe(404);
    expect((await call("PATCH", "/api/compositions/concept/elements", { slot: "nope", id: "x" })).statusCode).toBe(404);
  });

  it("is served to the player with the timelines registry made before its root's own script, and left as it is on disk", async () => {
    const dir = await writeProject("video/videos/concept");
    await writeFile(path.join(dir, "index.html"), `<!doctype html><html><head><title>c</title></head><body><div id="root" data-composition-id="concept-video" data-duration="1"></div><script>window.__timelines["concept-video"] = 1;</script></body></html>`);
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    const served = (await call("GET", "/api/compositions/concept/files/index.html")).body;
    expect(served.indexOf("window.__timelines = window.__timelines || {}")).toBeLessThan(served.indexOf('window.__timelines["concept-video"]'));
    expect(await readFile(path.join(store, "compositions", "concept", "index.html"), "utf8")).not.toContain("window.__timelines ||");
  });

  it("refuses a folder outside the producer's, one that isn't a project, and a name that's taken", async () => {
    await writeProject("video/videos/concept");
    expect((await call("POST", "/api/compositions/import", { producer: "t", path: "../.." })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/import", { producer: "t", path: "video" })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/import", { producer: "nope", path: "video/videos/concept" })).statusCode).toBe(404);
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    expect((await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" })).statusCode).toBe(409);
  });
});

describe("a composition's shots filmed again from their cases", () => {
  const manifestOf = (parameters: Record<string, unknown>) => ({ recipe: "Assets/Scripts/Editor/Cli/Shots/Recipes/ShootingRange.cs", parameters, commit: "abc", fps: 30, width: 1920, height: 1080, frames: 3, filmedAt: "2026-10-01T10:00:00.000Z" });

  /** A brought-in project playing one clip of the range recipe, its data in `.hyper/shots/`, and one picture of it (`data-still`). */
  async function writeVideo() {
    const dir = path.join(project, "video", "videos", "gun");
    await mkdir(path.join(dir, "compositions"), { recursive: true });
    await mkdir(path.join(dir, ".hyper", "shots"), { recursive: true });
    await mkdir(path.join(dir, "shots", "bullet-plain"), { recursive: true });
    await writeFile(path.join(dir, "index.html"), `<!doctype html><html><body><div id="root" data-composition-id="gun" data-start="0" data-duration="5" data-width="1920" data-height="1080"><div id="hook" data-composition-id="hook" data-composition-src="compositions/hook.html" data-start="0" data-duration="5"></div></div></body></html>`);
    await writeFile(path.join(dir, "compositions", "hook.html"), `<template id="hook-template"><div data-composition-id="hook"><script src=".hyper/shots/bullet-plain.js"></script><img data-still="bullet-plain@1"></div></template>`);
    await writeFile(path.join(dir, ".hyper", "shots", "bullet-plain.js"), `(window.__hyperShots ??= {})["bullet-plain"] = ${JSON.stringify({ manifest: manifestOf({ seconds: "5", fireAt: "1+1.6" }), rows: [] })};\n`);
    await writeFile(path.join(dir, "shots", "bullet-plain", "clip.mp4"), "old clip");
  }

  it("saves each shot's recipe and values, read as JSON, as a case of <composition>-<recipe>, and notes it", async () => {
    fakeDescribe();
    await writeVideo();
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/gun" });
    const saved = (await call("POST", "/api/compositions/gun/cases")).json();
    expect(saved.experiments).toMatchObject([{ name: "gun-range", recipe: "range", added: [{ case: "bullet-plain", from: "bullet-plain" }], failed: [] }]);
    const detail = (await call("GET", "/api/compositions/gun")).json() as CompositionDetail;
    expect(detail.footage).toEqual([{ shot: "bullet-plain", producer: "t", media: "clip", present: true, case: { experiment: "gun-range", case: "bullet-plain" }, passes: [] }]);
    const experiment = JSON.parse(await readFile(path.join(store, "producers", "t", "experiments", "gun-range.json"), "utf8"));
    expect(JSON.stringify(experiment)).toContain('"seconds":5');
    expect(JSON.stringify(experiment)).toContain('"fireAt":[1,1.6]');
  });

  it("saves a shot added on its own as a case of <composition>-<recipe> (ADR 0002), so a newer film of it can go in", async () => {
    fakeDescribe();
    const made = await make(["alpha"]);
    expect(made.footage).toMatchObject([{ shot: "alpha", case: { experiment: "first-range", case: "alpha" } }]);
    const added = (await call("POST", "/api/compositions/first/shots", { shots: [{ producer: "t", shot: "exp/a" }] })).json() as CompositionDetail;
    expect(added.footage.find((f) => f.shot === "a")).toMatchObject({ case: { experiment: "first-range", case: "a" } });
    const saved = (await call("GET", "/api/experiments?producer=t&recipe=range")).json() as { name: string; experiment: { cases: { name: string; set: unknown }[] } }[];
    expect(saved.find((e) => e.name === "first-range")!.experiment.cases.map((c) => c.name)).toEqual(["alpha", "a"]);

    // Its case filmed again, the new film is one of its case: it goes in when asked.
    expect((await call("POST", "/api/compositions/first/second-films", { requestedBy: "ui" })).json()).toMatchObject({ uncased: [] });
    await vi.waitFor(() => expect(existsSync(path.join(shots, "first-range", "alpha", "clip.mp4"))).toBe(true), { timeout: 20_000 });
    const used = await call("PUT", "/api/compositions/first/footage/alpha", { shot: "first-range/alpha" });
    expect(used.statusCode).toBe(200);
    // The scene now plays the newer film where it is kept; nothing is copied in, and Undo can take it back.
    expect(await readFile(path.join(store, "compositions", "first", "compositions", "alpha.html"), "utf8")).toContain('src="refs/shots/t/first-range/alpha/clip.mp4"');
    expect(existsSync(path.join(store, "compositions", "first", "shots", "alpha", "clip.mp4"))).toBe(false);
    expect((await call("GET", "/api/compositions/first/files/refs/shots/t/first-range/alpha/clip.mp4")).body).toBe("new clip");
  });

  it("saves a case for a shot a composition made before played without one, when it's filmed again", async () => {
    // Added while its producer couldn't say its recipes: it plays without a case, as compositions made before did.
    const made = await make(["alpha"]);
    expect(made.footage).toMatchObject([{ shot: "alpha", case: null }]);
    fakeDescribe();
    expect((await call("POST", "/api/compositions/first/refilm", { shots: ["alpha"], requestedBy: "ui" })).json()).toMatchObject({ queued: [{ shot: "alpha" }], uncased: [] });
    await vi.waitFor(async () => expect(((await call("GET", "/api/compositions/first")).json() as CompositionDetail).footage[0]).toMatchObject({ case: { experiment: "first-range", case: "alpha" } }), { timeout: 20_000 });
  });

  it("reads what a scene's footage recorded from the composition's own copy, with the recipe it was filmed with", async () => {
    fakeDescribe();
    await make();
    await call("POST", "/api/compositions/first/scenes", { producer: "t", recipe: "range", set: { seconds: 2 } });
    // Footage is present a beat before the scene takes the film's shot; wait for the scene's own data, not the file.
    await vi.waitFor(async () => expect((await call("GET", "/api/compositions/first/scenes/range/data")).json()).toMatchObject({ shot: "first-range/range" }), { timeout: 20_000 });
    const res = await call("GET", "/api/compositions/first/scenes/range/data");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ slot: "range", shot: "first-range/range", fps: 30, clipOffset: 0, rows: [], columns: [], recipe: "range", parameters: { seconds: 2 } });
    expect((await call("GET", "/api/compositions/first/scenes/nope/data")).statusCode).toBe(404);
  });

  it("puts a recipe in as a new scene from a new case, holding its place until its film lands", async () => {
    fakeDescribe();
    await make();
    const res = await call("POST", "/api/compositions/first/scenes", { producer: "t", recipe: "range", set: { seconds: 2 } });
    expect(res.statusCode).toBe(201);
    const made = res.json() as { composition: CompositionDetail; slot: string };
    expect(made.slot).toBe("range");
    const scene = made.composition.shotsInOrder.find((s) => s.slot === "range")!;
    expect(scene).toMatchObject({ recipe: "range", shot: "", seconds: 5 });
    expect(made.composition.footage.find((f) => f.shot === "range")).toMatchObject({ present: false, case: { experiment: "first-range", case: "range" } });

    // Footage is present a beat before the scene takes the film's shot and length; wait for the scene, not the file.
    await vi.waitFor(async () => expect(((await call("GET", "/api/compositions/first")).json() as CompositionDetail).shotsInOrder.at(-1)).toMatchObject({ slot: "range", shot: "first-range/range" }), { timeout: 20_000 });
    const after = (await call("GET", "/api/compositions/first")).json() as CompositionDetail;
    // The film's own length (3 frames at 30 fps) and shot, once it lands; the scene stays last.
    expect(after.shotsInOrder.at(-1)).toMatchObject({ slot: "range", seconds: 0.1, shot: "first-range/range" });
    expect(fake.films.at(-1)).toMatchObject({ recipe: "range", parameters: { seconds: 2 } });
    const saved = (await call("GET", "/api/experiments?producer=t&recipe=range")).json() as { name: string; experiment: { cases: { name: string; set: unknown }[] } }[];
    // Beside the cases of the shots it was made from.
    expect(saved.find((e) => e.name === "first-range")!.experiment.cases.find((c) => c.name === "range")).toEqual({ name: "range", set: { seconds: 2 } });

    // Another one of the same recipe is its own scene and case.
    const again = (await call("POST", "/api/compositions/first/scenes", { producer: "t", recipe: "range" })).json() as { slot: string };
    expect(again.slot).toBe("range-2");
  });

  it("starts empty at a size it's given, and takes its first scene from a recipe", async () => {
    fakeDescribe();
    expect((await call("POST", "/api/compositions", { name: "intro", shots: [] })).statusCode).toBe(400);
    const empty = await call("POST", "/api/compositions", { name: "intro", shots: [], width: 1080, height: 1920 });
    expect(empty.statusCode).toBe(201);
    expect(empty.json()).toMatchObject({ name: "intro", width: 1080, height: 1920, shots: 0, seconds: 0 });
    const res = await call("POST", "/api/compositions/intro/scenes", { producer: "t", recipe: "range" });
    expect(res.statusCode).toBe(201);
    expect((res.json() as { composition: CompositionDetail }).composition.shotsInOrder).toMatchObject([{ slot: "range", start: 0, seconds: 5, width: 1080, height: 1920 }]);
  });

  it("refuses a new scene in a brought-in project, or of a recipe the producer doesn't have", async () => {
    fakeDescribe();
    await writeVideo();
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/gun" });
    expect((await call("POST", "/api/compositions/gun/scenes", { producer: "t", recipe: "range" })).statusCode).toBe(409);
    await make();
    expect((await call("POST", "/api/compositions/first/scenes", { producer: "t", recipe: "nope" })).statusCode).toBe(404);
  });

  it("films a missing shot from its case and puts it back in, with its data script, once it lands", async () => {
    fakeDescribe();
    await writeVideo();
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/gun" });
    await call("POST", "/api/compositions/gun/cases");
    await rm(path.join(store, "compositions", "gun", "shots", "bullet-plain"), { recursive: true });
    expect(((await call("GET", "/api/compositions/gun")).json() as CompositionDetail).footage[0]!.present).toBe(false);

    const refilm = (await call("POST", "/api/compositions/gun/refilm", { requestedBy: "ui" })).json();
    expect(refilm).toMatchObject({ copied: [], queued: [{ shot: "bullet-plain" }], uncased: [] });
    await vi.waitFor(async () => expect(((await call("GET", "/api/compositions/gun")).json() as CompositionDetail).footage[0]!.present).toBe(true), { timeout: 20_000 });
    // Its data script is written a beat after the clip lands.
    await vi.waitFor(async () => expect(await readFile(path.join(store, "compositions", "gun", ".hyper", "shots", "bullet-plain.js"), "utf8")).toContain('"filmedAt":"2026-10-05T12:00:00.000Z"'), { timeout: 20_000 });
    expect(fake.films[0]).toMatchObject({ recipe: "range", parameters: { seconds: 5, fireAt: [1, 1.6] } });
    expect(await readFile(path.join(store, "compositions", "gun", "shots", "bullet-plain", "clip.mp4"), "utf8")).toBe("new clip");
    expect(await readFile(path.join(store, "compositions", "gun", ".hyper", "shots", "bullet-plain.js"), "utf8")).toContain('"filmedAt":"2026-10-05T12:00:00.000Z"');
  });

  it("refilms a shot that is already present when overwrite is true, queueing a new film and overwriting the footage", async () => {
    fakeDescribe();
    await writeVideo();
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/gun" });
    await call("POST", "/api/compositions/gun/cases");
    const detailBefore = (await call("GET", "/api/compositions/gun")).json() as CompositionDetail;
    expect(detailBefore.footage[0]!.present).toBe(true);

    // Write distinct marker into the existing clip so we can verify overwrite
    await writeFile(path.join(store, "compositions", "gun", "shots", "bullet-plain", "clip.mp4"), "existing clip");

    const refilm = (await call("POST", "/api/compositions/gun/refilm", { requestedBy: "ui", overwrite: true })).json();
    expect(refilm).toMatchObject({ copied: [], queued: [{ shot: "bullet-plain" }], uncased: [] });

    await vi.waitFor(async () => {
      const clip = await readFile(path.join(store, "compositions", "gun", "shots", "bullet-plain", "clip.mp4"), "utf8");
      expect(clip).toBe("new clip");
    }, { timeout: 20_000 });
  });

  it("refilms a specific shot when shots array is given, overwriting it even if present", async () => {
    fakeDescribe();
    await writeVideo();
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/gun" });
    await call("POST", "/api/compositions/gun/cases");

    await writeFile(path.join(store, "compositions", "gun", "shots", "bullet-plain", "clip.mp4"), "existing clip");

    const refilm = (await call("POST", "/api/compositions/gun/refilm", { requestedBy: "ui", shots: ["bullet-plain"] })).json();
    expect(refilm).toMatchObject({ copied: [], queued: [{ shot: "bullet-plain" }], uncased: [] });

    await vi.waitFor(async () => {
      const clip = await readFile(path.join(store, "compositions", "gun", "shots", "bullet-plain", "clip.mp4"), "utf8");
      expect(clip).toBe("new clip");
    }, { timeout: 20_000 });
  });

  it("puts a shot back as a still when its case is filmed as one now (the ui recipe), and says so", async () => {
    fakeDescribe();
    await writeVideo();
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/gun" });
    await call("POST", "/api/compositions/gun/cases");
    // The case's newest film is a still: a picture and one row of regions.
    const filmed = path.join(shots, "gun-range", "bullet-plain");
    await mkdir(filmed, { recursive: true });
    await writeFile(path.join(filmed, "still.png"), "png");
    await writeFile(path.join(filmed, "manifest.json"), JSON.stringify({ ...manifestOf({}), frames: 1, filmedAt: "2026-10-05T20:41:00.000Z" }));
    await writeFile(path.join(filmed, "data.json"), JSON.stringify([{ frame: 0, regions: { "cell-recoil": [1, 2, 3, 4] } }]));
    await rm(path.join(store, "compositions", "gun", "shots", "bullet-plain", "clip.mp4"));

    const refilm = (await call("POST", "/api/compositions/gun/refilm", { requestedBy: "ui" })).json();
    expect(refilm).toMatchObject({ copied: ["bullet-plain"], queued: [] });
    const detail = (await call("GET", "/api/compositions/gun")).json() as CompositionDetail;
    expect(detail.footage[0]).toMatchObject({ shot: "bullet-plain", media: "still", present: true });
    expect(existsSync(path.join(store, "compositions", "gun", "shots", "bullet-plain", "still.png"))).toBe(true);
    expect(existsSync(path.join(store, "compositions", "gun", "shots", "bullet-plain", "clip.mp4"))).toBe(false);
  });

  it("puts back a take's shot of its case: the case filmed as a take lands its clip beside it, read as that case's", async () => {
    fakeDescribe();
    await writeVideo();
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/gun" });
    await call("POST", "/api/compositions/gun/cases");
    // The case filmed as a take: no folder of its own, its clip's shot beside where it would be.
    const filmed = path.join(shots, "gun-range", "bullet-plain-again");
    await mkdir(filmed, { recursive: true });
    // A still, so no ffmpeg is needed to put it in.
    await writeFile(path.join(filmed, "still.png"), "take png");
    await writeFile(path.join(filmed, "manifest.json"), JSON.stringify({ ...manifestOf({}), frames: 1, take: "bullet-plain", clip: { name: "again" }, filmedAt: "2026-10-05T20:41:00.000Z" }));
    await rm(path.join(store, "compositions", "gun", "shots", "bullet-plain", "clip.mp4"));

    const refilm = (await call("POST", "/api/compositions/gun/refilm", { requestedBy: "ui" })).json();
    expect(refilm).toMatchObject({ copied: ["bullet-plain"], queued: [] });
    expect(await readFile(path.join(store, "compositions", "gun", "shots", "bullet-plain", "still.png"), "utf8")).toBe("take png");
  });

  it("puts a whole take's clip in the scene when it lands: the case filmed as a take makes no folder, its clips' shots land beside it", async () => {
    fakeDescribe();
    await writeVideo();
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/gun" });
    await call("POST", "/api/compositions/gun/cases");
    await rm(path.join(store, "compositions", "gun", "shots", "bullet-plain"), { recursive: true });
    // The producer films the case as a take: a shot per clip beside the folder named, none in it.
    fake.filmAnswer = async (r) => {
      const shots = [];
      for (const clip of ["intro", "again"]) {
        const folder = `${r.folder}-${clip}`;
        await mkdir(folder, { recursive: true });
        const manifest = { ...manifestOf(r.parameters), frames: 1, take: path.basename(r.folder), clip: { name: clip }, filmedAt: "2026-10-05T12:00:00.000Z" };
        await writeFile(path.join(folder, "manifest.json"), JSON.stringify(manifest));
        await writeFile(path.join(folder, "still.png"), `take ${clip}`);
        shots.push({ folder, manifest });
      }
      return { state: "done", folder: shots[0]!.folder, manifest: shots[0]!.manifest, shots } as never;
    };

    const refilm = (await call("POST", "/api/compositions/gun/refilm", { requestedBy: "ui" })).json();
    expect(refilm).toMatchObject({ copied: [], queued: [{ shot: "bullet-plain" }], uncased: [] });
    await vi.waitFor(async () => expect(await readFile(path.join(store, "compositions", "gun", "shots", "bullet-plain", "still.png"), "utf8")).toBe("take intro"), { timeout: 20_000 });
    expect(existsSync(path.join(shots, "gun-range", "bullet-plain"))).toBe(false);
  });

  it("puts a whole take's clip in as the format's pass when it lands: a take's shots land beside the pass's folder, not in it", async () => {
    fakeDescribe();
    await writeVideo();
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/gun" });
    await call("POST", "/api/compositions/gun/cases");
    expect((await call("POST", "/api/compositions/gun/formats", { width: 1080, height: 1920 })).statusCode).toBe(201);
    fake.filmAnswer = async (r) => {
      const shots = [];
      for (const clip of ["intro", "again"]) {
        const folder = `${r.folder}-${clip}`;
        await mkdir(folder, { recursive: true });
        const manifest = { ...manifestOf(r.parameters), frames: 1, take: path.basename(r.folder), clip: { name: clip }, filmedAt: "2026-10-05T12:00:00.000Z" };
        await writeFile(path.join(folder, "manifest.json"), JSON.stringify(manifest));
        await writeFile(path.join(folder, "still.png"), `take ${clip}`);
        shots.push({ folder, manifest });
      }
      return { state: "done", folder: shots[0]!.folder, manifest: shots[0]!.manifest, shots } as never;
    };
    const answer = (await call("POST", "/api/compositions/gun/refilm", { format: "9x16", overwrite: true, requestedBy: "ui" })).json();
    expect(answer).toMatchObject({ queued: [{ shot: "bullet-plain" }] });
    await vi.waitFor(async () => expect(await readFile(path.join(store, "compositions", "gun", "shots", "bullet-plain", "9x16.png"), "utf8")).toBe("take intro"), { timeout: 20_000 });
  });

  it("names the shot a landed film puts in: the scene's own clip of a take, the first clip when the case names none, and none when the case's clip isn't there", () => {
    const take = (clips: string[]): never => ({ shot: "g/c", outcome: { state: "done", shots: clips.map((c) => ({ folder: `/s/g/c-${c}`, manifest: { take: "c", clip: { name: c } } })) } }) as never;
    expect(landedShot("/s", take(["a", "b"]), "b")).toBe("g/c-b");
    expect(landedShot("/s", take(["a", "b"]), undefined)).toBe("g/c-a");
    expect(landedShot("/s", take(["a", "b"]), "gone")).toBeNull();
  });

  it("films a second film of each clip beside its first, for the determinism report, and leaves the footage as it is", async () => {
    fakeDescribe();
    await writeVideo();
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/gun" });
    await call("POST", "/api/compositions/gun/cases");
    const first = (await call("POST", "/api/compositions/gun/second-films", { requestedBy: "ui" })).json();
    expect(first).toMatchObject({ queued: [{ shot: "bullet-plain" }], uncased: [] });
    await vi.waitFor(() => expect(fake.films).toHaveLength(1), { timeout: 20_000 });
    // The route's old name, from before a take meant one run of several shots, still answers.
    const second = (await call("POST", "/api/compositions/gun/takes", { requestedBy: "ui" })).json();
    expect(second.queued).toHaveLength(1);
    await vi.waitFor(() => expect(fake.films).toHaveLength(2), { timeout: 20_000 });
    expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["bullet-plain", "bullet-plain-2"]);
    expect(fake.films[1]).toMatchObject({ recipe: "range", parameters: { seconds: 5, fireAt: [1, 1.6] } });
    expect(await readFile(path.join(store, "compositions", "gun", "shots", "bullet-plain", "clip.mp4"), "utf8")).toBe("old clip");
    expect((await call("POST", "/api/compositions/nope/second-films", {})).statusCode).toBe(404);
  });
});
