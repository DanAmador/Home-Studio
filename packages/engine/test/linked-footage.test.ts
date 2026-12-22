import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, FootageAnswer, FormatNeeds, FormatPassesAnswer, SceneFootage } from "@homestudio/contract/api";
import { linksIn, parseCaseRef } from "../src/compositions/linked-footage";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

// A busy machine (CI runners, a render beside it) stretches an engine start and its lint through npx; a hang still fails.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

/**
 * Footage inside an authored scene that names its case (`data-case`): its case's parameters shown and
 * edited in the producer's store, filmed again, and the new film put in as its elements' src, one change.
 */

let engine: Engine;
let store: string;
let made: { project: string; shots: string };
let fake: FakeProducer;

beforeEach(async () => {
  made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  fake.describe = async () =>
    ({ contract: "1", producer: "t", commit: null, recipes: [{ name: "range", about: "a range", events: [{ kind: "hit", label: "hit", columns: "*Damage", when: "rises", by: 0.5, detail: "+{by} damage" }], needs: { ui: false, stage: null }, parameters: [{ name: "seconds", type: { kind: "number" } }, { name: "title", type: { kind: "text" } }] }], valueTypes: [] }) as never;
  fake.catalog = async () => ({ contract: "1", producer: "t", commit: null, entries: [] }) as never;
  fake.filmAnswer = async (r) => {
    await mkdir(r.folder, { recursive: true });
    const manifest = { recipe: "range", parameters: r.parameters, commit: "def", fps: 30, width: 1920, height: 1080, frames: 3, filmedAt: "2026-10-05T12:00:00.000Z" };
    await writeFile(path.join(r.folder, "manifest.json"), JSON.stringify(manifest));
    await writeFile(path.join(r.folder, "clip.mp4"), "new clip");
    return { state: "done", folder: r.folder, manifest } as never;
  };
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null });
  expect((await call("POST", "/api/compositions", { name: "devlog", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
  // The case its footage names, saved as an experiment of the range recipe.
  expect((await call("POST", "/api/experiments", { producer: "t", name: "trail", experiment: { recipe: "range", fixed: { seconds: 2 }, cases: [{ name: "open", set: { title: "OVERDRIVE" } }] } })).statusCode).toBe(200);
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const sceneFile = () => readFile(path.join(store, "compositions", "devlog", "compositions", "open.html"), "utf8");

/** An authored scene playing the producer's shot `alpha` as the footage of case trail/open, twice over. */
const scene = `<template id="open">
  <div id="open-root" data-composition-id="open" data-width="1920" data-height="1080">
    <video id="open-v" class="clip" data-case="t:trail/open" src="refs/shots/t/alpha/clip.mp4" data-start="0.5" data-duration="1" data-media-start="0.2" muted playsinline></video>
    <video id="open-echo" class="clip" data-case="t:trail/open" src="refs/shots/t/alpha/clip.mp4" data-start="1" data-duration="0.5" muted playsinline style="opacity: 0.5"></video>
  </div>
  <script>
    (function () {
      window.__timelines["open"] = gsap.timeline({ paused: true });
    })();
  </script>
</template>
`;

describe("a case reference", () => {
  it("reads <producer>:<experiment>/<case>, nothing else", () => {
    expect(parseCaseRef("arcade:playtest/open-title")).toEqual({ producer: "arcade", case: { experiment: "playtest", case: "open-title" } });
    expect(parseCaseRef("playtest/open-title")).toBeNull();
    expect(parseCaseRef("arcade:playtest")).toBeNull();
  });

  it("groups a scene's elements by the case they name, a still's too, and leaves one naming none", () => {
    const links = linksIn(`${scene}<img id="ui" data-case="t:trail/ui" src="refs/shots/t/trail/ui/still.png"><video src="shots/x/clip.mp4"></video>`);
    expect(links.map((l) => [l.ref, l.media, l.playing, l.elements.map((e) => e.id)])).toEqual([
      ["t:trail/open", "clip", "alpha", ["open-v", "open-echo"]],
      ["t:trail/ui", "still", "trail/ui", ["ui"]],
    ]);
    expect(links[0]!.elements[0]).toMatchObject({ start: 0.5, mediaStart: 0.2, rate: 1 });
  });
});

describe("an authored scene's linked footage", () => {
  it("shows its case's recipe and values in the detail, edits them in the case and films it again in place, one change Undo takes back", async () => {
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: scene, seconds: 2 })).statusCode).toBe(201);
    const detail = (await call("GET", "/api/compositions/devlog")).json() as CompositionDetail;
    expect(detail.shotsInOrder.find((s) => s.slot === "open")!.footage).toMatchObject([{ ref: "t:trail/open", producer: "t", case: { experiment: "trail", case: "open" }, recipe: "range", values: { seconds: 2, title: "OVERDRIVE" }, playing: "alpha" }]);

    const read = (await call("GET", "/api/compositions/devlog/scenes/open/footage")).json() as SceneFootage;
    expect(read.footage[0]!.parameters!.map((p) => p.name)).toEqual(["seconds", "title"]);

    const set = await call("PUT", "/api/compositions/devlog/scenes/open/footage", { case: "t:trail/open", values: { title: "WIRED", seconds: null }, refilm: true, requestedBy: "ui" });
    expect(set.statusCode, set.body).toBe(200);
    const answer = set.json() as FootageAnswer;
    // Its own value taken back leaves the experiment's.
    expect(answer).toMatchObject({ problems: [], footage: { values: { seconds: 2, title: "WIRED" } } });
    expect(answer.job).not.toBeNull();
    await vi.waitFor(async () => expect(await sceneFile()).toContain('src="refs/shots/t/trail/open/clip.mp4"'), { timeout: 20_000 });
    expect(fake.films.at(-1)).toMatchObject({ recipe: "range", parameters: { seconds: 2, title: "WIRED" } });
    const html = await sceneFile();
    // Both elements play the new film, every other attribute as it was.
    expect(html.match(/refs\/shots\/t\/trail\/open\/clip\.mp4/g)).toHaveLength(2);
    expect(html).toContain('data-media-start="0.2"');
    expect(html).toContain('style="opacity: 0.5"');
    expect(((await call("GET", "/api/compositions/devlog")).json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "open")!.footage![0]!.playing).toBe("trail/open");

    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await sceneFile()).not.toContain("trail/open/clip.mp4");
    // Its film is on offer, never put in by itself; asked, it goes in. Only a film of its own case does.
    const offered = ((await call("GET", "/api/compositions/devlog")).json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "open")!.footage![0]!;
    expect(offered).toMatchObject({ playing: "alpha", newest: "trail/open" });
    expect((await call("POST", "/api/compositions/devlog/scenes/open/footage/use", { case: "t:trail/open", shot: "exp/a" })).statusCode).toBe(409);
    expect((await call("POST", "/api/compositions/devlog/scenes/open/footage/use", { case: "t:trail/open" })).statusCode).toBe(200);
    expect(await sceneFile()).toContain('src="refs/shots/t/trail/open/clip.mp4"');

    // Filmed again as it is: the next film lands beside the first.
    const again = await call("POST", "/api/compositions/devlog/scenes/open/footage/refilm", { case: "t:trail/open", requestedBy: "ui" });
    expect(again.statusCode, again.body).toBe(202);
    await vi.waitFor(async () => expect(await sceneFile()).toContain('src="refs/shots/t/trail/open-2/clip.mp4"'), { timeout: 20_000 });
  }, 30_000);

  it("lands a refilm in every scene of the composition playing its case, one change Undo takes back", async () => {
    const between = scene.replaceAll("open", "between").replaceAll("t:trail/between", "t:trail/open");
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: scene, seconds: 2 })).statusCode).toBe(201);
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "between", html: between, seconds: 2 })).statusCode).toBe(201);
    const betweenFile = () => readFile(path.join(store, "compositions", "devlog", "compositions", "between.html"), "utf8");
    expect(await betweenFile()).toContain('data-case="t:trail/open"');

    const refilm = await call("POST", "/api/compositions/devlog/scenes/open/footage/refilm", { case: "t:trail/open", requestedBy: "ui" });
    expect(refilm.statusCode, refilm.body).toBe(202);
    await vi.waitFor(async () => expect(await sceneFile()).toContain('src="refs/shots/t/trail/open/clip.mp4"'), { timeout: 20_000 });
    // The scenes are written one after the other: wait for the second too.
    await vi.waitFor(async () => expect((await betweenFile()).match(/refs\/shots\/t\/trail\/open\/clip\.mp4/g)).toHaveLength(2), { timeout: 20_000 });

    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await sceneFile()).not.toContain("trail/open/clip.mp4");
    expect(await betweenFile()).not.toContain("trail/open/clip.mp4");
    // Use puts a film in its own scene only.
    expect((await call("POST", "/api/compositions/devlog/scenes/between/footage/use", { case: "t:trail/open" })).statusCode).toBe(200);
    expect(await betweenFile()).toContain("trail/open/clip.mp4");
    expect(await sceneFile()).not.toContain("trail/open/clip.mp4");
  }, 30_000);

  it("lands a refilm of a case filmed as a take: its first clip's shot, which lands beside the case's folder, not in it", async () => {
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: scene, seconds: 2 })).statusCode).toBe(201);
    fake.filmAnswer = async (r) => {
      const shots = [];
      for (const clip of ["intro", "again"]) {
        const folder = `${r.folder}-${clip}`;
        await mkdir(folder, { recursive: true });
        const manifest = { recipe: "range", parameters: r.parameters, commit: "def", fps: 30, width: 1920, height: 1080, frames: 3, take: path.basename(r.folder), clip: { name: clip }, filmedAt: "2026-10-05T12:00:00.000Z" };
        await writeFile(path.join(folder, "manifest.json"), JSON.stringify(manifest));
        await writeFile(path.join(folder, "clip.mp4"), `take ${clip}`);
        shots.push({ folder, manifest });
      }
      return { state: "done", folder: shots[0]!.folder, manifest: shots[0]!.manifest, shots } as never;
    };
    const refilm = await call("POST", "/api/compositions/devlog/scenes/open/footage/refilm", { case: "t:trail/open", requestedBy: "ui" });
    expect(refilm.statusCode, refilm.body).toBe(202);
    await vi.waitFor(async () => expect(await sceneFile()).toContain('src="refs/shots/t/trail/open-intro/clip.mp4"'), { timeout: 20_000 });
  }, 30_000);

  it("refuses a case the scene doesn't name, or one that isn't saved", async () => {
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: scene.replaceAll("t:trail/open", "t:trail/gone"), seconds: 2 })).statusCode).toBe(201);
    expect((await call("PUT", "/api/compositions/devlog/scenes/open/footage", { case: "t:trail/open", values: {} })).statusCode).toBe(404);
    const unsaved = await call("POST", "/api/compositions/devlog/scenes/open/footage/refilm", { case: "t:trail/gone" });
    expect(unsaved.statusCode).toBe(404);
    expect(unsaved.json().message).toContain("no saved case trail/gone");
  }, 30_000);

  it("films a linked case through a format's tall view, its own values kept, and queues nothing for its own shape", async () => {
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: scene, seconds: 2 })).statusCode).toBe(201);
    expect((await call("POST", "/api/compositions/devlog/formats", { width: 1080, height: 1920 })).statusCode).toBe(201);
    const res = await call("POST", "/api/compositions/devlog/scenes/open/footage/pass", { case: "t:trail/open", format: "9x16", requestedBy: "ui" });
    expect(res.statusCode, res.body).toBe(202);
    expect(res.json()).toMatchObject({ job: { shot: "trail/open-in-tall", parameters: { seconds: 2, title: "OVERDRIVE" } } });
    const own = await call("POST", "/api/compositions/devlog/scenes/open/footage/pass", { case: "t:trail/open", format: "16x9" });
    expect(own.statusCode).toBe(409);
  }, 30_000);
});

describe("what a format needs of linked footage", () => {
  async function tall() {
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: scene, seconds: 2 })).statusCode).toBe(201);
    expect((await call("POST", "/api/compositions/devlog/formats", { width: 1080, height: 1920 })).statusCode).toBe(201);
  }

  it("lists a case once however many elements play it, as needing its pass", async () => {
    await tall();
    const res = await call("GET", "/api/compositions/devlog/formats/9x16/needs");
    expect(res.statusCode, res.body).toBe(200);
    const needs = res.json() as FormatNeeds;
    expect(needs).toMatchObject({ format: "9x16", crop: [], footage: [{ ref: "t:trail/open", state: "needs", pass: null, clips: [{ slot: "open", element: "open-v" }, { slot: "open", element: "open-echo" }] }] });
    expect((await call("GET", "/api/compositions/devlog/formats/16x9/needs")).statusCode).toBe(409);
    expect((await call("GET", "/api/compositions/devlog/formats/3x4/needs")).statusCode).toBe(404);
  }, 30_000);

  it("films one pass per case that needs one, skips a case whose pass is being filmed, and refuses the composition's own shape", async () => {
    await tall();
    // The pass stays on the stage until the test lets it land.
    let land!: () => void;
    const gate = new Promise<void>((resolve) => (land = resolve));
    const filmed = fake.filmAnswer;
    fake.filmAnswer = async (r, onProgress) => {
      await gate;
      return filmed(r, onProgress);
    };
    const first = await call("POST", "/api/compositions/devlog/formats/9x16/passes", { requestedBy: "ui" });
    expect(first.statusCode, first.body).toBe(202);
    const answer = first.json() as FormatPassesAnswer;
    expect(answer).toMatchObject({ queued: [{ ref: "t:trail/open", job: { shot: "trail/open-in-tall" } }], playing: 0, skipped: [] });
    expect(answer.queued).toHaveLength(1);

    const again = await call("POST", "/api/compositions/devlog/formats/9x16/passes", {});
    expect(again.statusCode).toBe(202);
    expect(again.json()).toEqual({ queued: [], playing: 0, skipped: [{ ref: "t:trail/open", why: "a pass is being filmed" }] });

    expect((await call("POST", "/api/compositions/devlog/formats/16x9/passes", {})).statusCode).toBe(409);

    land();
    await vi.waitFor(async () => expect(((await call("GET", "/api/compositions/devlog/formats/9x16/needs")).json() as FormatNeeds).footage[0]).toMatchObject({ state: "plays", pass: "trail/open-in-tall" }), { timeout: 20_000 });
    expect((await call("POST", "/api/compositions/devlog/formats/9x16/passes", {})).json()).toEqual({ queued: [], playing: 1, skipped: [] });
  }, 30_000);

  it("films a case once when two Film alls overlap", async () => {
    await tall();
    let land!: () => void;
    const gate = new Promise<void>((resolve) => (land = resolve));
    const filmed = fake.filmAnswer;
    fake.filmAnswer = async (r, onProgress) => {
      await gate;
      return filmed(r, onProgress);
    };
    const [a, b] = await Promise.all([call("POST", "/api/compositions/devlog/formats/9x16/passes", {}), call("POST", "/api/compositions/devlog/formats/9x16/passes", {})]);
    expect([a.statusCode, b.statusCode]).toEqual([202, 202]);
    const answers = [a.json(), b.json()] as FormatPassesAnswer[];
    expect(answers.flatMap((x) => x.queued)).toHaveLength(1);
    expect(answers.flatMap((x) => x.skipped)).toEqual([{ ref: "t:trail/open", why: "Film all is already running for 9x16" }]);
    expect(((await call("GET", "/api/films")).json() as { shot: string }[]).filter((j) => j.shot.startsWith("trail/open-in-tall"))).toHaveLength(1);
    land();
  }, 30_000);

  it("queues the cases it can and says why it skipped one it couldn't", async () => {
    await tall();
    // A case that was never saved, whose film's recipe the producer doesn't describe: it can't be filmed again.
    const ghost = scene.replaceAll("open", "ghost");
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "ghost", html: ghost, seconds: 2 })).statusCode).toBe(201);
    const res = await call("POST", "/api/compositions/devlog/formats/9x16/passes", {});
    expect(res.statusCode, res.body).toBe(202);
    const answer = res.json() as FormatPassesAnswer;
    expect(answer.queued.map((q) => q.ref)).toEqual(["t:trail/open"]);
    expect(answer.skipped).toEqual([{ ref: "t:trail/ghost", why: expect.stringContaining("trail/ghost") }]);
  }, 30_000);
});

describe("footage that names no case", () => {
  // The recipe also has a view parameter, the film's camera: never part of a case (ADR 0003).
  // The engine remembers a producer's recipes for a few seconds; the beforeEach above already asked, so time moves on past that.
  let later = 0;
  beforeEach(() => {
    const real = Date.now.bind(Date);
    later = 11_000;
    vi.spyOn(Date, "now").mockImplementation(() => real() + later);
    const plain = fake.describe;
    fake.describe = async () => {
      const d = (await plain()) as unknown as { recipes: { parameters: unknown[] }[] };
      return { ...d, recipes: d.recipes.map((r) => ({ ...r, parameters: [...r.parameters, { name: "cam", type: { kind: "text" }, role: "view" }] })) } as never;
    };
  });
  afterEach(() => vi.restoreAllMocks());

  /** A film the producer made of a case no experiment saves, and a scene playing it by reference alone. */
  async function unsavedScene(parameters: Record<string, unknown> = { seconds: 3, title: "DUEL" }) {
    const dir = path.join(made.shots, "unsaved", "duel");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ recipe: "range", parameters, commit: "abc", fps: 30, width: 1920, height: 1080, frames: 3, filmedAt: "2026-10-01T00:00:00.000Z" }));
    await writeFile(path.join(dir, "clip.mp4"), "clip");
    // The brute takes a hit at frame 10 (a third of a second in).
    await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 60 }, (_, frame) => ({ frame, t: frame / 30, bruteDamage: frame >= 10 ? 3 : 0 }))));
    const plain = scene.replaceAll(' data-case="t:trail/open"', "").replaceAll("refs/shots/t/alpha/clip.mp4", "refs/shots/t/unsaved/duel/clip.mp4");
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: plain, seconds: 2 })).statusCode).toBe(201);
  }

  it("is linked by its shot's folder, its recipe and values read from the film's manifest until it's saved", async () => {
    await unsavedScene();
    const written = await sceneFile();

    const read = (await call("GET", "/api/compositions/devlog/scenes/open/footage")).json() as SceneFootage;
    expect(read.footage).toHaveLength(1);
    expect(read.footage[0]).toMatchObject({ ref: "t:unsaved/duel", saved: false, recipe: "range", values: { seconds: 3, title: "DUEL" }, playing: "unsaved/duel" });
    expect(read.footage[0]!.elements.map((e) => e.id)).toEqual(["open-v", "open-echo"]);
    // Each clip is cut on the first event in the stretch of its film it plays.
    expect(read.footage[0]!.elements.map((e) => e.sync)).toEqual(["event:hit:brute#1", "event:hit:brute#1"]);
    // Nothing was written to the scene for being read.
    expect(await sceneFile()).toBe(written);
    // The composition detail, which the studio reads, lists it too.
    const detail = (await call("GET", "/api/compositions/devlog")).json() as CompositionDetail;
    expect(detail.shotsInOrder.find((x) => x.slot === "open")!.footage).toMatchObject([{ ref: "t:unsaved/duel", saved: false, recipe: "range", values: { seconds: 3, title: "DUEL" } }]);
  }, 30_000);

  it("is saved as a case of its experiment the first time it's filmed again, from its film's manifest", async () => {
    await unsavedScene();

    const refilm = await call("POST", "/api/compositions/devlog/scenes/open/footage/refilm", { case: "t:unsaved/duel", requestedBy: "ui" });
    expect(refilm.statusCode, refilm.body).toBe(202);
    const experiments = (await call("GET", "/api/experiments?producer=t")).json() as { name: string; experiment: { recipe: string; cases: { name: string; set: Record<string, unknown> }[] } }[];
    expect(experiments.find((e) => e.name === "unsaved")?.experiment).toMatchObject({ recipe: "range", cases: [{ name: "duel", set: { seconds: 3, title: "DUEL" } }] });
  }, 30_000);

  const experimentsOf = async () => (await call("GET", "/api/experiments?producer=t")).json() as { name: string; experiment: { recipe: string; fixed?: Record<string, unknown>; views?: Record<string, Record<string, unknown>>; cases: { name: string; set: Record<string, unknown>; view?: string }[] } }[];
  const refilm = () => call("POST", "/api/compositions/devlog/scenes/open/footage/refilm", { case: "t:unsaved/duel", requestedBy: "ui" });
  /** Waits for the film to land: the scene's elements then play it and say their case. */
  async function landed() {
    for (let i = 0; i < 300; i++) {
      if ((await sceneFile()).includes('data-case="t:unsaved/duel"')) return sceneFile();
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("the film never landed in the scene");
  }

  it("keeps its film's camera out of its case: a view of its own, and the scene says its case once the film lands", async () => {
    await unsavedScene({ seconds: 3, title: "DUEL", cam: "wide" });
    expect((await refilm()).statusCode).toBe(202);
    const saved = (await experimentsOf()).find((e) => e.name === "unsaved")!.experiment;
    expect(saved.cases).toEqual([{ name: "duel", set: { seconds: 3, title: "DUEL" }, view: "duel" }]);
    expect(saved.views).toEqual({ duel: { cam: "wide" } });
    const html = await landed();
    expect(html).toMatch(/id="open-v"[^>]*data-case="t:unsaved\/duel"|data-case="t:unsaved\/duel"[^>]*id="open-v"/);
    expect(html).toContain("refs/shots/t/unsaved/duel-2/clip.mp4");
  }, 30_000);

  it("films a pass of an unsaved case through the tall view without the case's own camera, the experiment's tall view kept when it has one", async () => {
    await unsavedScene({ seconds: 3, title: "DUEL", cam: "wide" });
    expect((await call("POST", "/api/compositions/devlog/formats", { width: 1080, height: 1920 })).statusCode).toBe(201);
    const pass = () => call("POST", "/api/compositions/devlog/scenes/open/footage/pass", { case: "t:unsaved/duel", format: "9x16", requestedBy: "ui" });
    const first = await pass();
    expect(first.statusCode, first.body).toBe(202);
    const job = first.json().job as { shot: string; parameters: Record<string, unknown> };
    expect(job.shot).toBe("unsaved/duel-in-tall");
    expect(job.parameters).toEqual({ seconds: 3, title: "DUEL", size: "2160x3840" });
    expect(job.parameters).not.toHaveProperty("cam");
    // The experiment keeps the tall view by name, beside the case's own camera.
    expect((await experimentsOf()).find((e) => e.name === "unsaved")!.experiment.views).toEqual({ duel: { cam: "wide" }, tall: { size: "2160x3840" } });

    // A tall view the owner tuned wins as it is.
    const saved = (await experimentsOf()).find((e) => e.name === "unsaved")!.experiment;
    const tuned = { ...saved, views: { ...saved.views, tall: { size: "2160x3840", cam: "tall" } } };
    expect((await call("POST", "/api/experiments", { producer: "t", name: "unsaved", experiment: tuned })).statusCode).toBe(200);
    const second = await pass();
    expect(second.statusCode, second.body).toBe(202);
    expect((second.json().job as { parameters: Record<string, unknown> }).parameters).toEqual({ seconds: 3, title: "DUEL", size: "2160x3840", cam: "tall" });
  }, 30_000);

  it("is appended to an experiment that exists, its values already fixed there left out and its other cases as they were", async () => {
    await unsavedScene();
    const before = { recipe: "range", fixed: { seconds: 3 }, cases: [{ name: "other", set: { title: "OTHER" } }] };
    expect((await call("POST", "/api/experiments", { producer: "t", name: "unsaved", experiment: before })).statusCode).toBe(200);
    expect((await refilm()).statusCode).toBe(202);
    const saved = (await experimentsOf()).find((e) => e.name === "unsaved")!.experiment;
    expect(saved.fixed).toEqual({ seconds: 3 });
    expect(saved.cases).toEqual([
      { name: "other", set: { title: "OTHER" } },
      { name: "duel", set: { title: "DUEL" } },
    ]);
  }, 30_000);

  it("is refused when its experiment films another recipe", async () => {
    await unsavedScene();
    expect((await call("POST", "/api/experiments", { producer: "t", name: "unsaved", experiment: { recipe: "elsewhere", cases: [{ name: "other", set: {} }] } })).statusCode).toBe(200);
    const answer = await refilm();
    expect(answer.statusCode, answer.body).toBe(409);
    expect((await experimentsOf()).find((e) => e.name === "unsaved")!.experiment.cases.map((c) => c.name)).toEqual(["other"]);
  }, 30_000);

  it("is not saved while its recipe can't be described: its film's camera couldn't be told from its case", async () => {
    await unsavedScene({ seconds: 3, title: "DUEL", cam: "wide" });
    expect(((await call("GET", "/api/compositions/devlog/scenes/open/footage")).json() as SceneFootage).footage).toHaveLength(1);
    const describe = fake.describe;
    for (const gone of [() => Promise.reject(new Error("not ready")), async () => ({ contract: "1", producer: "t", commit: null, recipes: [], valueTypes: [] }) as never]) {
      fake.describe = gone as never;
      later += 11_000; // the engine's remembered description of the recipes has gone stale
      const answer = await refilm();
      expect(answer.statusCode, answer.body).toBe(409);
      expect(answer.body).toContain("can't describe range");
      expect((await experimentsOf()).find((e) => e.name === "unsaved")).toBeUndefined();
    }
    fake.describe = describe;
  }, 30_000);

  it("plays another case in one element, which then says its case, while the other keeps naming none", async () => {
    await unsavedScene();
    const dir = path.join(made.shots, "trail", "open");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ recipe: "range", parameters: { seconds: 2, title: "OVERDRIVE" }, commit: "abc", fps: 30, width: 1920, height: 1080, frames: 3, filmedAt: "2026-10-02T00:00:00.000Z" }));
    await writeFile(path.join(dir, "clip.mp4"), "clip");
    const chosen = await call("PUT", "/api/compositions/devlog/scenes/open/footage/choice", { element: "open-v", ref: "t:trail/open" });
    expect(chosen.statusCode, chosen.body).toBe(200);
    const html = await sceneFile();
    const tag = (id: string) => new RegExp(`<video[^>]*id="${id}"[^>]*>`).exec(html)![0];
    expect(tag("open-v")).toContain('data-case="t:trail/open"');
    expect(tag("open-v")).toContain("refs/shots/t/trail/open/clip.mp4");
    expect(tag("open-echo")).not.toContain("data-case");
  }, 30_000);
});
