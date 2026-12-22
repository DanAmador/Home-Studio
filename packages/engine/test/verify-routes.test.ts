import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FilmOutcome } from "@homestudio/contract";
import type { CompositionDetail, FilmJob, FootageOutdated, RenderRecord, ShotList } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest, rows } from "./fixtures";

/** Fastify's `inject` sends `host: localhost:80`. */
const INJECT_PORT = 80;

let engine: Engine;
let fake: FakeProducer;
let project: string;
let shots: string;
let store: string;
let films = 0;

const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: project }).toString().trim();
const head = () => git("rev-parse", "HEAD");
const RECIPE = "recipes/range.recipe.ts";

/** The range recipe, from its own file, with a schedule; filming writes a shot from the commit checked out now, its clip numbered. */
function fakeRange() {
  fake.describe = async () =>
    ({
      contract: 1,
      producer: "t",
      commit: null,
      recipes: [{ name: "range", about: "a range", file: RECIPE, needs: { ui: false, stage: null }, parameters: [{ name: "seconds", type: { kind: "number" } }, { name: "schedule", type: { kind: "values", name: "act" }, default: [{ t: 0, who: "play", do: "click" }, { t: 1, who: "stop", do: "click" }] }] }],
      valueTypes: [{ name: "act", fields: [{ name: "t", type: { kind: "number" } }, { name: "who", type: { kind: "text" } }, { name: "do", type: { kind: "text" } }] }],
    }) as never;
  fake.catalog = async () => ({ contract: 1, producer: "t", commit: null, hash: "x", kinds: {}, entries: [] }) as never;
  fake.filmAnswer = async (r): Promise<FilmOutcome> => {
    if (r.dry) return { state: "verified", reached: [{ frames: 40, actions: [{ frame: 3, do: "click", who: "play", words: "Click play" }, { frame: 33, do: "click", who: "stop", words: "Click stop" }], beats: [] }] };
    await mkdir(r.folder, { recursive: true });
    const made = manifest({ recipe: "range", parameters: r.parameters, commit: head(), filmedAt: new Date(Date.UTC(2026, 9, 7, 12, 0, ++films)).toISOString() });
    await writeFile(path.join(r.folder, "manifest.json"), JSON.stringify(made));
    await writeFile(path.join(r.folder, "data.json"), JSON.stringify(rows));
    await writeFile(path.join(r.folder, "clip.mp4"), `clip ${films}`);
    return { state: "done", folder: r.folder, manifest: made };
  };
}

beforeEach(async () => {
  const made = await makeProducer();
  project = made.project;
  shots = made.shots;
  store = await makeStore();
  films = 0;
  // The producer is a repo: its recipe's file and an app folder, committed.
  await mkdir(path.join(project, "recipes"), { recursive: true });
  await mkdir(path.join(project, "app"), { recursive: true });
  await writeFile(path.join(project, RECIPE), "export default {};\n");
  await writeFile(path.join(project, "app", "page.ts"), "one\n");
  git("init", "-q");
  git("add", "recipes", "app");
  git("commit", "-q", "-m", "first");
  const config = resolveConfig({ port: INJECT_PORT, store, producers: [{ id: "t", adapter: "fake", path: project, shotsDir: shots, appPaths: ["app"] }] }, project, {
    HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg",
  });
  fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  fakeRange();
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => "c0ffee", renderer: { version: "0.8.82", render: (_folder, _entry, output) => writeFile(output, "mp4") } });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const job = async (id: string) => ((await call("GET", "/api/films")).json() as FilmJob[]).find((j) => j.id === id)!;
const ended = (id: string) => vi.waitFor(async () => expect(["done", "failed"]).toContain((await job(id)).state), { timeout: 5000 });

describe("verify, through the API", () => {
  it("queues a dry film that keeps no shot and says each schedule action's status", async () => {
    const res = await call("POST", "/api/films", { producer: "t", recipe: "range", parameters: { seconds: 2 }, shot: "alpha", dry: true, requestedBy: "ui" });
    expect(res.statusCode).toBe(202);
    const id = (res.json() as FilmJob).id;
    await ended(id);
    const done = await job(id);
    expect(done).toMatchObject({ state: "done", dry: true, shot: "alpha", outcome: { state: "verified" } });
    expect(done.statuses).toEqual([
      {
        parameter: "schedule",
        clip: null,
        actions: [
          { index: 0, t: 0, do: "click", who: "play", status: "reached", frame: 3, words: "Click play" },
          { index: 1, t: 1, do: "click", who: "stop", status: "reached", frame: 33, words: "Click stop" },
        ],
      },
    ]);
    expect(fake.films[0]).toMatchObject({ dry: true });
    expect(fake.films[0]!.folder.startsWith(shots)).toBe(false);
  });

  it("serves a failed verify's screenshot, and says where it failed", async () => {
    fake.filmAnswer = async (r) => {
      await mkdir(r.folder, { recursive: true });
      await writeFile(path.join(r.folder, "failure.png"), "png");
      return { state: "failed", code: "stage_failed", problems: [], message: "No stop.", reached: [{ frames: 10, actions: [{ frame: 3, do: "click", who: "play", words: "Click play" }], beats: [] }], screenshot: path.join(r.folder, "failure.png") };
    };
    const id = ((await call("POST", "/api/films", { producer: "t", recipe: "range", parameters: {}, dry: true })).json() as FilmJob).id;
    await ended(id);
    expect((await job(id)).statuses?.[0]?.actions.map((a) => a.status)).toEqual(["reached", "failed"]);
    const picture = await call("GET", `/api/films/${id}/failure.png`);
    expect(picture.statusCode).toBe(200);
    expect(picture.headers["content-type"]).toBe("image/png");
    expect(picture.body).toBe("png");
    expect((await call("GET", "/api/films/nope/failure.png")).statusCode).toBe(404);
  });
});

describe("outdated shots", () => {
  const shotOf = async (id: string) => ((await call("GET", "/api/shots?producer=t")).json() as ShotList).shots.find((s) => s.id === id)!;
  const writeShot = async (id: string, commit: string) => {
    await mkdir(path.join(shots, id), { recursive: true });
    await writeFile(path.join(shots, id, "manifest.json"), JSON.stringify(manifest({ recipe: "range", commit })));
    await writeFile(path.join(shots, id, "clip.mp4"), "x");
    await writeFile(path.join(shots, id, "data.json"), JSON.stringify(rows));
  };

  it("are shots filmed before their recipe's file or a declared app path changed, said in their health", async () => {
    await writeShot("fresh", head());
    expect((await shotOf("fresh")).health).toEqual([]);

    await writeFile(path.join(project, RECIPE), "export default { changed: true };\n");
    await vi.waitFor(async () => expect((await shotOf("fresh")).health).toEqual([{ code: "outdated", level: "warn", message: expect.stringContaining(RECIPE) }]), { timeout: 8000 });
    git("commit", "-q", "-am", "second");
    await writeShot("newer", head());
    await vi.waitFor(async () => expect((await shotOf("newer")).health).toEqual([]), { timeout: 8000 });

    await writeFile(path.join(project, "app", "page.ts"), "two\n");
    await vi.waitFor(async () => expect((await shotOf("newer")).health[0]?.message).toContain("app/page.ts"), { timeout: 8000 });
    // A commit git doesn't know can't be told: the fixture's other shots aren't outdated.
    expect((await shotOf("alpha")).health).toEqual([]);
  }, 20_000);
});

describe("a composition's outdated footage", () => {
  const outdated = async () => (await call("GET", "/api/compositions/first/outdated")).json() as FootageOutdated[];
  /** The film the scene plays: the clip its file refers to, as the player is served it (ADR 0005). */
  const clip = async () => {
    const ref = /src="(refs\/shots\/[^"]+)"/.exec(await readFile(path.join(store, "compositions", "first", "compositions", "range.html"), "utf8"))![1]!;
    return (await call("GET", `/api/compositions/first/files/${ref}`)).body;
  };
  const landed = async () => expect(((await call("GET", "/api/compositions/first")).json() as CompositionDetail).footage.find((f) => f.shot === "range")!.present).toBe(true);

  it("shows, films anew on Refilm outdated, offers the new film without putting it in, and puts it in when asked", async () => {
    await call("POST", "/api/compositions", { name: "first", shots: [], width: 1920, height: 1080 });
    await call("POST", "/api/compositions/first/scenes", { producer: "t", recipe: "range", set: { seconds: 2 } });
    await vi.waitFor(landed, { timeout: 5000 });
    expect(await outdated()).toEqual([{ shot: "range", producer: "t", playing: "first-range/range", outdated: null, newer: null }]);

    await writeFile(path.join(project, RECIPE), "export default { changed: true };\n");
    git("commit", "-q", "-am", "second");
    await vi.waitFor(async () => expect((await outdated())[0]!.outdated).toContain(RECIPE), { timeout: 8000 });

    const refilm = (await call("POST", "/api/compositions/first/refilm", { outdated: true, requestedBy: "ui" })).json();
    expect(refilm).toMatchObject({ copied: [], queued: [{ shot: "range" }], uncased: [] });
    await vi.waitFor(async () => expect((await outdated())[0]!.newer).toMatchObject({ shot: "first-range/range-2", outdated: null }), { timeout: 8000 });
    // Offered, never swapped in.
    expect(await clip()).toBe("clip 1");
    expect((await outdated())[0]).toMatchObject({ playing: "first-range/range", outdated: expect.stringContaining(RECIPE) });

    expect((await call("PUT", "/api/compositions/first/footage/range", { shot: "exp/a" })).statusCode).toBe(409);
    const used = await call("PUT", "/api/compositions/first/footage/range", { shot: "first-range/range-2" });
    expect(used.statusCode).toBe(200);
    expect((used.json() as CompositionDetail).footage[0]).toMatchObject({ shot: "range", present: true });
    expect(await clip()).toBe("clip 2");
    await vi.waitFor(async () => expect(await outdated()).toEqual([{ shot: "range", producer: "t", playing: "first-range/range-2", outdated: null, newer: null }]), { timeout: 8000 });
  }, 30_000);

  it("a render names the film it played: a newer film of the scene's case put in, not the one the scene was made from", async () => {
    await call("POST", "/api/compositions", { name: "first", shots: [], width: 1920, height: 1080 });
    await call("POST", "/api/compositions/first/scenes", { producer: "t", recipe: "range", set: { seconds: 2 } });
    await vi.waitFor(landed, { timeout: 5000 });
    expect((await call("POST", "/api/compositions/first/refilm", { shots: ["range"], requestedBy: "ui" })).json()).toMatchObject({ queued: [{ shot: "range" }] });
    await vi.waitFor(async () => expect(await clip()).toBe("clip 2"), { timeout: 8000 });

    await call("POST", "/api/renders", { composition: "first", label: "newer", requestedBy: "ui" });
    const renders = () => call("GET", "/api/renders?composition=first").then((r) => r.json() as RenderRecord[]);
    await vi.waitFor(async () => expect(await renders()).toHaveLength(1), { timeout: 5000 });
    expect((await renders())[0]!.shots).toEqual([{ slot: "range", producer: "t", shot: "first-range/range-2", start: 0, seconds: 0.1, filmedAt: "2026-10-07T12:00:02.000Z" }]);
  }, 30_000);

  it("tells an authored scene's linked footage outdated once its recipe's file changed, in the detail and not in the list Refilm outdated films", async () => {
    // A film of the case, filmed at the commit checked out now, and a scene playing it by its case.
    await mkdir(path.join(shots, "lit"), { recursive: true });
    await writeFile(path.join(shots, "lit", "manifest.json"), JSON.stringify(manifest({ recipe: "range", commit: head() })));
    await writeFile(path.join(shots, "lit", "clip.mp4"), "x");
    await call("POST", "/api/compositions", { name: "first", shots: [], width: 1920, height: 1080 });
    const html = `<template id="open">
  <div id="open-root" data-composition-id="open" data-width="1920" data-height="1080">
    <video id="open-v" class="clip" data-case="t:trail/open" src="refs/shots/t/lit/clip.mp4" data-start="0" data-duration="1" muted playsinline></video>
  </div>
  <script>
    (function () {
      window.__timelines["open"] = gsap.timeline({ paused: true });
    })();
  </script>
</template>
`;
    expect((await call("POST", "/api/compositions/first/authored", { slot: "open", html, seconds: 1 })).statusCode).toBe(201);
    const linked = async () => ((await call("GET", "/api/compositions/first")).json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "open")!.footage![0]!;
    expect(await linked()).toMatchObject({ ref: "t:trail/open", playing: "lit", outdated: null });

    await writeFile(path.join(project, RECIPE), "export default { changed: true };\n");
    git("commit", "-q", "-am", "second");
    await vi.waitFor(async () => expect((await linked()).outdated).toContain(RECIPE), { timeout: 8000 });
    expect(await outdated()).toEqual([]);
  }, 30_000);
});
