import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, Cue } from "@homestudio/contract/api";
import type { Compositions } from "../src/compositions/compositions";
import { registerCompositions } from "../src/compositions/routes";
import { resolveConfig } from "../src/config";
import { MarksError } from "../src/marks";
import { createEngine, type Engine } from "../src/server";
import { StoreError } from "../src/store";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * The composition routes one by one (compositions/routes.ts): what each answers when it works, and the
 * status and body it refuses with. The behaviour behind them is compositions.test.ts's; this is the HTTP.
 */

let engine: Engine;
let project: string;

beforeEach(async () => {
  const made = await makeProducer();
  project = made.project;
  const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {
    HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg",
  });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const make = async (name = "first", shots = ["alpha", "exp/a"]) => {
  const res = await call("POST", "/api/compositions", { name, shots: shots.map((shot) => ({ producer: "t", shot })) });
  expect(res.statusCode).toBe(201);
  return res.json() as CompositionDetail;
};
const cue = (id: string, text = "Here"): Cue => ({ id, kind: "caption", start: 0.5, duration: 1, text, target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null });

/** An engine refusal: its status, and the body's error word and message. */
const refused = async (res: Awaited<ReturnType<typeof call>>, status: number, message?: string | RegExp) => {
  expect(res.statusCode, res.body).toBe(status);
  const body = res.json() as { error: string; message: string };
  expect(body.error).toBe({ 400: "bad_request", 404: "not_found", 409: "conflict" }[status]);
  if (message !== undefined) expect(body.message).toMatch(message);
};
/** Fastify's own refusal of a body or query its schema doesn't take. */
const invalid = (res: Awaited<ReturnType<typeof call>>, message: string | RegExp) => {
  expect(res.statusCode, res.body).toBe(400);
  expect(res.json()).toMatchObject({ statusCode: 400, code: "FST_ERR_VALIDATION", error: "Bad Request" });
  expect((res.json() as { message: string }).message).toMatch(message);
};

/** A HyperFrames project in the producer's folder, as a game writes one: one scene. */
async function writeProject(rel: string, withIndex = true) {
  const dir = path.join(project, rel);
  await mkdir(path.join(dir, "compositions"), { recursive: true });
  if (withIndex) {
    await writeFile(
      path.join(dir, "index.html"),
      `<!doctype html><html><body><div id="root" data-composition-id="concept-video" data-start="0" data-duration="7" data-width="1920" data-height="1080"><div id="weapon" data-composition-id="weapon" data-composition-src="compositions/weapon.html" data-start="0" data-duration="7" data-track-index="0"></div></div></body></html>`,
    );
  }
  await writeFile(path.join(dir, "compositions", "weapon.html"), `<template id="weapon-template"><div data-composition-id="weapon"></div></template>`);
}

describe("GET /api/compositions and /api/compositions/:name", () => {
  it("lists none, then the one made; reads it by name", async () => {
    expect((await call("GET", "/api/compositions")).json()).toEqual([]);
    await make();
    const list = await call("GET", "/api/compositions");
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject([{ name: "first", shots: 2, width: 1920, height: 1080 }]);
    const read = await call("GET", "/api/compositions/first");
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ name: "first", shots: 2, src: "/api/compositions/first/files/index.html" });
  });

  it("answers 404 for a composition there isn't", async () => {
    await refused(await call("GET", "/api/compositions/nope"), 404, 'No composition "nope".');
  });
});

describe("POST /api/compositions", () => {
  it("answers 201 with the composition made", async () => {
    const res = await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }] });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: "first", shots: 1 });
  });

  it("refuses a body without shots, a bad name, a name taken, a size out of range, and a shot or producer there isn't", async () => {
    invalid(await call("POST", "/api/compositions", { name: "first" }), "body must have required property 'shots'");
    invalid(await call("POST", "/api/compositions", { name: "first", shots: [], width: 8, height: 1920 }), "body/width must be >= 16");
    await refused(await call("POST", "/api/compositions", { name: "Not ok", shots: [{ producer: "t", shot: "alpha" }] }), 400, /"Not ok" can't name a composition/);
    await refused(await call("POST", "/api/compositions", { name: "intro", shots: [] }), 400, /needs a shot, or its width and height/);
    await make();
    await refused(await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }] }), 409, 'A composition "first" exists already.');
    await refused(await call("POST", "/api/compositions", { name: "other", shots: [{ producer: "t", shot: "no-manifest" }] }), 404, /t has no filmed shot "no-manifest"/);
    await refused(await call("POST", "/api/compositions", { name: "other", shots: [{ producer: "nope", shot: "alpha" }] }), 404, 'No producer "nope".');
  });
});

describe("POST /api/compositions/import", () => {
  it("answers 201 with the project brought in", async () => {
    await writeProject("video/videos/concept");
    const res = await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: "concept", source: { producer: "t" } });
  });

  it("refuses a body without a path, a producer there isn't, a path outside its folder, and a folder that isn't a HyperFrames project", async () => {
    invalid(await call("POST", "/api/compositions/import", { producer: "t" }), "body must have required property 'path'");
    await refused(await call("POST", "/api/compositions/import", { producer: "nope", path: "video" }), 404, 'No producer "nope".');
    await refused(await call("POST", "/api/compositions/import", { producer: "t", path: "../elsewhere" }), 400, /isn't inside t's folder/);
    await writeProject("video/videos/bare", false);
    await refused(await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/bare" }), 400, /has no index.html, so it isn't a HyperFrames project/);
  });
});

describe("the shots of a composition", () => {
  it("adds, moves, re-marks and removes a shot, each answering the composition as it is now", async () => {
    await make();
    const added = await call("POST", "/api/compositions/first/shots", { shots: [{ producer: "t", shot: "exp/b" }] });
    expect(added.statusCode).toBe(200);
    expect((added.json() as CompositionDetail).shotsInOrder.map((s) => s.slot)).toEqual(["alpha", "a", "b"]);
    const moved = await call("POST", "/api/compositions/first/shots/b/move", { to: 0 });
    expect(moved.statusCode).toBe(200);
    expect((moved.json() as CompositionDetail).shotsInOrder.map((s) => s.slot)).toEqual(["b", "alpha", "a"]);
    const marked = await call("POST", "/api/compositions/first/shots/alpha/marks", {});
    expect(marked.statusCode).toBe(200);
    expect(marked.json()).toMatchObject({ name: "first" });
    const removed = await call("DELETE", "/api/compositions/first/shots/a");
    expect(removed.statusCode).toBe(200);
    expect((removed.json() as CompositionDetail).shotsInOrder.map((s) => s.slot)).toEqual(["b", "alpha"]);
  });

  it("refuses a composition there isn't, a shot there isn't, and taking out the last one", async () => {
    await refused(await call("POST", "/api/compositions/nope/shots", { shots: [{ producer: "t", shot: "alpha" }] }), 404, 'No composition "nope".');
    await make("first", ["alpha"]);
    await refused(await call("POST", "/api/compositions/first/shots/nope/move", { to: 0 }), 404, '"first" has no shot "nope".');
    await refused(await call("POST", "/api/compositions/first/shots/nope/marks", {}), 404, '"first" has no shot "nope".');
    await refused(await call("DELETE", "/api/compositions/first/shots/nope"), 404, '"first" has no shot "nope".');
    await refused(await call("DELETE", "/api/compositions/first/shots/alpha"), 409, "A composition keeps at least one shot.");
  });

  it("refuses adding shots with no body, and moving a shot to a place that isn't a number, instead of failing or guessing", async () => {
    await make();
    invalid(await call("POST", "/api/compositions/first/shots"), /body/);
    invalid(await call("POST", "/api/compositions/first/shots/a/move", { to: "last" }), "body/to must be integer");
    invalid(await call("POST", "/api/compositions/first/shots/a/move", {}), "body must have required property 'to'");
  });

  it("refuses editing a brought-in project's shots with 409", async () => {
    await writeProject("video/videos/concept");
    await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" });
    await refused(await call("POST", "/api/compositions/concept/shots", { shots: [{ producer: "t", shot: "alpha" }] }), 409, /was brought in from t's/);
  });
});

describe("the cues of a composition", () => {
  it("sets a cue and takes it out", async () => {
    await make();
    const set = await call("PUT", "/api/compositions/first/cues", { slot: "alpha", cue: cue("alpha-c1") });
    expect(set.statusCode).toBe(200);
    expect((set.json() as CompositionDetail).shotsInOrder[0]!.cues).toEqual([cue("alpha-c1")]);
    const gone = await call("DELETE", "/api/compositions/first/cues?slot=alpha&id=alpha-c1");
    expect(gone.statusCode).toBe(200);
    expect((gone.json() as CompositionDetail).shotsInOrder[0]!.cues).toEqual([]);
  });

  it("refuses a cue without an id, a format that isn't one, a scene or cue there isn't, and a format the composition doesn't render in", async () => {
    await make();
    invalid(await call("PUT", "/api/compositions/first/cues", { slot: "alpha", cue: {} }), "body/cue must have required property 'id'");
    invalid(await call("PUT", "/api/compositions/first/cues", { slot: "alpha", cue: cue("alpha-c1"), format: "tall" }), /body\/format must match pattern/);
    await refused(await call("PUT", "/api/compositions/first/cues", { slot: "nope", cue: cue("nope-c1") }), 404, '"first" has no shot "nope".');
    await refused(await call("PUT", "/api/compositions/first/cues", { slot: "alpha", cue: cue("alpha-c1"), format: "1x1" }), 404, /doesn't render in 1x1/);
    await refused(await call("PUT", "/api/compositions/first/cues", { slot: "alpha", cue: cue("alpha-c1"), format: "16x9" }), 409, /own shape/);
    await refused(await call("DELETE", "/api/compositions/first/cues?slot=alpha&id=nope"), 404, 'alpha has no cue "nope".');
  });

  it("refuses taking out a cue without naming its scene and id", async () => {
    await make();
    invalid(await call("DELETE", "/api/compositions/first/cues"), "querystring must have required property 'slot'");
    invalid(await call("DELETE", "/api/compositions/first/cues?slot=alpha"), "querystring must have required property 'id'");
  });
});

describe("the cue elements of a composition", () => {
  it("edits, copies and takes out an element", async () => {
    await make();
    await call("PUT", "/api/compositions/first/cues", { slot: "alpha", cue: cue("alpha-c1") });
    const edited = await call("PATCH", "/api/compositions/first/elements", { slot: "alpha", id: "alpha-c1", start: 1 });
    expect(edited.statusCode).toBe(200);
    expect((edited.json() as CompositionDetail).shotsInOrder[0]!.cues[0]).toMatchObject({ id: "alpha-c1", start: 1 });
    const copied = await call("POST", "/api/compositions/first/elements/copy", { slot: "alpha", id: "alpha-c1", start: 2 });
    expect(copied.statusCode).toBe(201);
    // Past the end of its clip, and of the video: the copy goes on the last clip, where it shows (editor-by-hand 840).
    expect((copied.json() as CompositionDetail).shotsInOrder.map((s) => s.cues.length)).toEqual([1, 1]);
    const removed = await call("DELETE", "/api/compositions/first/elements?slot=alpha&id=alpha-c1");
    expect(removed.statusCode).toBe(200);
    expect((removed.json() as CompositionDetail).shotsInOrder[0]!.cues.map((c) => c.id)).not.toContain("alpha-c1");
  });

  it("refuses a body that doesn't fit, a property a cue can't set, and an element there isn't", async () => {
    await make();
    await call("PUT", "/api/compositions/first/cues", { slot: "alpha", cue: cue("alpha-c1") });
    invalid(await call("PATCH", "/api/compositions/first/elements", { slot: "alpha", id: "alpha-c1", duration: 0 }), "body/duration must be > 0");
    invalid(await call("POST", "/api/compositions/first/elements/copy", { slot: "alpha" }), "body must have required property 'id'");
    await refused(await call("PATCH", "/api/compositions/first/elements", { slot: "alpha", id: "alpha-c1", props: { start: "3" } }), 400, /"start" isn't a property a cue can set/);
    await refused(await call("PATCH", "/api/compositions/first/elements", { slot: "alpha", id: "nope", start: 1 }), 404);
    await refused(await call("POST", "/api/compositions/first/elements/copy", { slot: "alpha", id: "nope" }), 404);
    await refused(await call("DELETE", "/api/compositions/first/elements?slot=alpha&id=nope"), 404);
    invalid(await call("DELETE", "/api/compositions/first/elements?slot=alpha"), "querystring must have required property 'id'");
  });
});

describe("PUT /api/compositions/:name/variables", () => {
  it("declares a scene's variable and sets its value", async () => {
    await make();
    const res = await call("PUT", "/api/compositions/first/variables", { slot: "alpha", declared: [{ id: "item", type: "string", label: "Item", default: "Revolver" }], values: { item: "Boomstick" } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ name: "first" });
  });

  it("refuses a type there isn't, a name a variable can't have, and a scene there isn't", async () => {
    await make();
    invalid(await call("PUT", "/api/compositions/first/variables", { slot: "alpha", declared: [{ id: "item", type: "vector", label: "Item", default: 1 }] }), /body\/declared\/0\/type must be equal to one of the allowed values/);
    await refused(await call("PUT", "/api/compositions/first/variables", { slot: "alpha", declared: [{ id: "1st", type: "number", label: "First", default: 1 }] }), 400, /"1st" can't name a variable/);
    await refused(await call("PUT", "/api/compositions/first/variables", { slot: "nope", values: {} }), 404, '"first" has no scene "nope".');
  });
});

describe("a scene's data and length", () => {
  it("reads what a scene's footage recorded, and trims its length", async () => {
    const made = await make();
    const data = await call("GET", "/api/compositions/first/scenes/alpha/data");
    expect(data.statusCode).toBe(200);
    expect(data.json()).toMatchObject({ rows: expect.any(Array) });
    const alpha = made.shotsInOrder[0]!;
    const trimmed = await call("PUT", "/api/compositions/first/scenes/alpha/length", { seconds: alpha.seconds / 2 });
    expect(trimmed.statusCode).toBe(200);
    expect((trimmed.json() as CompositionDetail).shotsInOrder[0]!.seconds).toBeCloseTo(alpha.seconds / 2, 2);
  });

  it("refuses a scene there isn't, and a length of 0", async () => {
    await make();
    await refused(await call("GET", "/api/compositions/first/scenes/nope/data"), 404, '"first" has no scene "nope".');
    await refused(await call("PUT", "/api/compositions/first/scenes/nope/length", { seconds: 1 }), 404, '"first" has no scene "nope".');
    invalid(await call("PUT", "/api/compositions/first/scenes/alpha/length", { seconds: 0 }), "body/seconds must be > 0");
  });
});

describe("undo", () => {
  it("says what it would take back, takes it back, then answers 409 with nothing left", async () => {
    await make();
    expect((await call("GET", "/api/compositions/first/undo")).json()).toEqual({ next: null });
    await refused(await call("POST", "/api/compositions/first/undo"), 409, '"first" has nothing to undo.');
    await call("PUT", "/api/compositions/first/cues", { slot: "alpha", cue: cue("alpha-c1") });
    const next = (await call("GET", "/api/compositions/first/undo")).json() as { next: string };
    expect(next.next).toContain("alpha-c1");
    const undone = await call("POST", "/api/compositions/first/undo");
    expect(undone.statusCode).toBe(200);
    const body = undone.json() as { composition: CompositionDetail; undid: string };
    expect(body.undid).toContain("alpha-c1");
    expect(body.composition.shotsInOrder[0]!.cues).toEqual([]);
  });

  it("answers 404 for a composition there isn't", async () => {
    await refused(await call("GET", "/api/compositions/nope/undo"), 404);
    await refused(await call("POST", "/api/compositions/nope/undo"), 404);
  });
});

describe("POST /api/compositions/:name/runtime", () => {
  it("answers the composition with its runtime brought up to date, or 404", async () => {
    await make();
    const res = await call("POST", "/api/compositions/first/runtime");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: "first" });
    await refused(await call("POST", "/api/compositions/nope/runtime"), 404, 'No composition "nope".');
  });
});

describe("POST /api/compositions/:name/copy", () => {
  it("answers 201 with the copy at its size", async () => {
    await make();
    const res = await call("POST", "/api/compositions/first/copy", { to: "first-tall", width: 1080, height: 1920 });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: "first-tall", width: 1080, height: 1920 });
  });

  it("refuses a name it can't take, a name taken, and a composition there isn't", async () => {
    await make();
    await refused(await call("POST", "/api/compositions/first/copy", { to: "Tall", width: 1080, height: 1920 }), 400, /"Tall" can't name a composition/);
    await refused(await call("POST", "/api/compositions/first/copy", { to: "first", width: 1080, height: 1920 }), 409, 'A composition "first" exists already.');
    await refused(await call("POST", "/api/compositions/nope/copy", { to: "other", width: 1080, height: 1920 }), 404, 'No composition "nope".');
  });

  it("refuses a copy with no name or no size, instead of failing or making one of no size", async () => {
    await make();
    invalid(await call("POST", "/api/compositions/first/copy"), /body/);
    invalid(await call("POST", "/api/compositions/first/copy", { to: "first-tall" }), "body must have required property 'width'");
    invalid(await call("POST", "/api/compositions/first/copy", { to: "first-tall", width: 4, height: 1920 }), "body/width must be >= 16");
    expect((await call("GET", "/api/compositions")).json()).toHaveLength(1);
  });
});

describe("the formats of a composition", () => {
  it("adds one and takes it out", async () => {
    await make();
    const added = await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 });
    expect(added.statusCode).toBe(201);
    expect((added.json() as CompositionDetail).formats.map((f) => f.id)).toEqual(["16x9", "9x16"]);
    const removed = await call("DELETE", "/api/compositions/first/formats/9x16");
    expect(removed.statusCode).toBe(200);
    expect((removed.json() as CompositionDetail).formats.map((f) => f.id)).toEqual(["16x9"]);
  });

  it("refuses a size out of range, one it renders in already, its own shape, and one it doesn't render in", async () => {
    await make();
    invalid(await call("POST", "/api/compositions/first/formats", { width: 1080 }), "body must have required property 'height'");
    invalid(await call("POST", "/api/compositions/first/formats", { width: 1080, height: 9000 }), "body/height must be <= 8192");
    await refused(await call("POST", "/api/compositions/first/formats", { width: 3840, height: 2160 }), 409, '"first" renders in 16x9 already.');
    await refused(await call("DELETE", "/api/compositions/first/formats/16x9"), 409, /16x9 is "first"'s own shape/);
    await refused(await call("DELETE", "/api/compositions/first/formats/1x1"), 404, '"first" doesn\'t render in 1x1.');
    await refused(await call("POST", "/api/compositions/nope/formats", { width: 1080, height: 1920 }), 404, 'No composition "nope".');
  });
});

describe("the framing of a composition", () => {
  it("lists each scene's framing, or answers 404", async () => {
    await make();
    const res = await call("GET", "/api/compositions/first/framing");
    expect(res.statusCode).toBe(200);
    expect((res.json() as { slot: string }[]).map((s) => s.slot)).toEqual(["alpha", "a"]);
    await refused(await call("GET", "/api/compositions/nope/framing"), 404, 'No composition "nope".');
  });

  it("refuses a body that doesn't fit, its own shape, a format it doesn't render in, and a scene it doesn't play", async () => {
    await make();
    await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 });
    invalid(await call("PUT", "/api/compositions/first/framing", { src: "compositions/alpha.html", index: 0, format: "tall" }), /body\/format must match pattern/);
    invalid(await call("PUT", "/api/compositions/first/framing", { src: "compositions/alpha.html", index: 0, format: "9x16", pad: 5 }), "body/pad must be <= 4");
    await refused(await call("PUT", "/api/compositions/first/framing", { src: "compositions/alpha.html", index: 0, format: "16x9", target: "p1" }), 409, /own shape/);
    await refused(await call("PUT", "/api/compositions/first/framing", { src: "compositions/alpha.html", index: 0, format: "1x1", target: "p1" }), 404, /doesn't render in 1x1/);
    await refused(await call("PUT", "/api/compositions/first/framing", { src: "../secret.html", index: 0, format: "9x16", target: "p1" }), 404, /plays no scene/);
  });
});

describe("GET /api/compositions/:name/files/*", () => {
  it("serves the root with the timeline registry made first, a format's root, and a clip as video", async () => {
    await make();
    const root = await call("GET", "/api/compositions/first/files/index.html");
    expect(root.statusCode).toBe(200);
    expect(root.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(root.body).toMatch(/<head[^>]*><script>window\.__timelines = window\.__timelines \|\| \{\};<\/script>/);
    const own = await call("GET", "/api/compositions/first/files/?format=16x9");
    expect(own.statusCode).toBe(200);
    expect(own.body).toContain("window.__timelines = window.__timelines || {};");
    // The clip is the producer's, served from where it is kept (ADR 0005).
    const clip = await call("GET", "/api/compositions/first/files/refs/shots/t/alpha/clip.mp4");
    expect(clip.statusCode).toBe(200);
    expect(clip.headers["content-type"]).toBe("video/mp4");
  });

  it("answers 404 for a composition there isn't, a file there isn't, a format it doesn't render in, and anything outside its folder", async () => {
    await make();
    await refused(await call("GET", "/api/compositions/nope/files/index.html"), 404, 'No composition "nope".');
    await refused(await call("GET", "/api/compositions/first/files/missing.html"), 404, "missing.html isn't in first.");
    await refused(await call("GET", "/api/compositions/first/files/index.html?format=1x1"), 404, '"first" doesn\'t render in 1x1.');
    await refused(await call("GET", "/api/compositions/first/files/..%2F..%2F.gitignore"), 404);
    await refused(await call("GET", "/api/compositions/first/files/..%2Fcomposition.json"), 404);
  });

  it("serves nothing of the store outside a composition when the name climbs out of compositions/", async () => {
    await make();
    // The store's own files, each there: a composition's record, and the engine's claim on the store.
    for (const [name, file] of [
      ["%2E%2E", "compositions/first/composition.json"],
      ["%2E%2E", "queue/engine.json"],
      ["first%2F..%2F..", "compositions/first/composition.json"],
      ["first%2F..", "first/composition.json"],
      ["%2E", "first/composition.json"],
    ]) {
      const res = await call("GET", `/api/compositions/${name}/files/${file}`);
      expect(res.statusCode, `${name} ${file}: ${res.body.slice(0, 80)}`).toBe(404);
    }
  });
});

describe("how the routes answer what the compositions throw", () => {
  /** The routes on their own, over compositions whose every call throws `error`. */
  const over = async (error: unknown) => {
    const app = Fastify();
    const throwing = new Proxy({}, { get: () => async () => Promise.reject(error) }) as unknown as Compositions;
    registerCompositions(app, throwing);
    await app.ready();
    return app;
  };

  it("answers a store or marks refusal with 409, and anything else with 500", async () => {
    for (const [error, status, word] of [
      [new StoreError("The store is busy."), 409, "conflict"],
      [new MarksError("The marks don't parse."), 409, "conflict"],
    ] as const) {
      const app = await over(error);
      const res = await app.inject({ method: "GET", url: "/api/compositions/first" });
      expect(res.statusCode).toBe(status);
      expect(res.json()).toEqual({ error: word, message: error.message });
      await app.close();
    }
    const app = await over(new TypeError("Cannot read properties of undefined"));
    const res = await app.inject({ method: "POST", url: "/api/compositions/first/undo" });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ statusCode: 500, error: "Internal Server Error", message: "Cannot read properties of undefined" });
    await app.close();
  });
});
