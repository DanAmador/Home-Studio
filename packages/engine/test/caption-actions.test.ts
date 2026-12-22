import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest, rows } from "./fixtures";

/**
 * A tutorial's per-action captions (`caption_actions`): a caption on each action of a scene's footage in the
 * words the shot recorded, from the action's second to the next one's, written as one change.
 */

let engine: Engine;
let store: string;

/** A 10 s web shot filmed clean: a click at 2 s, a provider's verb with its argument at 4 s, a type at 9 s. */
const tour = manifest({
  pointer: "overlay",
  frames: 300,
  actions: [
    { frame: 60, do: "click", who: "testid:detailsBtn", words: "Click Details" },
    { frame: 120, do: "annotate", who: "page", words: "Add a shape annotation: Frame" },
    { frame: 270, do: "type", who: "field:note", words: 'Type "Motor" into the note field' },
    { frame: 276, do: "click", who: "testid:saveBtn", words: "Click Save" },
  ],
});

beforeEach(async () => {
  const made = await makeProducer();
  const shot = path.join(made.shots, "tour");
  await mkdir(shot, { recursive: true });
  await writeFile(path.join(shot, "manifest.json"), JSON.stringify(tour));
  await writeFile(path.join(shot, "data.json"), JSON.stringify(rows));
  await writeFile(path.join(shot, "clip.mp4"), "0123456789");
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  await call("POST", "/api/compositions", { name: "motor", shots: [{ producer: "t", shot: "tour" }, { producer: "t", shot: "alpha" }] });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "PUT", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const captions = async () => ((await call("GET", "/api/compositions/motor")).json() as CompositionDetail).shotsInOrder[0]!.elements.filter((e) => e.kind === "caption").map((e) => [e.id, e.start, e.duration, e.words[0]!.text]);

describe("a scene's actions captioned", () => {
  it("puts each action's words on the frame from its second to the next action's, four at most, the scene's end ending the last, and never over the next one's when it comes sooner", async () => {
    const res = await call("POST", "/api/compositions/motor/scenes/tour/action-captions");
    expect(res.statusCode, res.body).toBe(200);
    expect(await captions()).toEqual([
      ["tour-action-1", 2, 2, "Click Details"],
      ["tour-action-2", 4, 4, "Add a shape annotation: Frame"],
      ["tour-action-3", 9, 0.2, 'Type "Motor" into the note field'],
      ["tour-action-4", 9.2, 0.8, "Click Save"],
    ]);
    // The cursor the clean footage got when it was added is still there.
    expect(await readFile(path.join(store, "compositions", "motor", "compositions", "tour.html"), "utf8")).toContain('data-cue="cursor"');
  });

  it("writes them anew when applied again, leaves any other cue where it is, and is one change Undo takes back whole", async () => {
    await call("PUT", "/api/compositions/motor/cues", { slot: "tour", cue: { id: "mine", kind: "caption", start: 0, duration: 1, text: "Mine", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "top", mark: null } });
    await call("POST", "/api/compositions/motor/scenes/tour/action-captions");
    const once = await captions();
    await call("POST", "/api/compositions/motor/scenes/tour/action-captions");
    expect((await captions()).map((c) => c[0])).toEqual(["mine", "tour-action-1", "tour-action-2", "tour-action-3", "tour-action-4"]);
    expect((await captions()).slice(1)).toEqual(once.slice(1));
    expect((await call("POST", "/api/compositions/motor/undo")).statusCode).toBe(200);
    expect((await captions()).map((c) => c[0])).toEqual(["mine"]);
  });

  it("is refused, writing nothing, for a scene whose footage records no actions and for a scene there isn't", async () => {
    const none = await call("POST", "/api/compositions/motor/scenes/alpha/action-captions");
    expect(none.statusCode).toBe(409);
    expect(none.json().message).toMatch(/alpha.*no actions to caption/);
    expect((await call("POST", "/api/compositions/motor/scenes/nowhere/action-captions")).statusCode).toBe(404);
  });
});
