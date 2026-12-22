import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { timesOf } from "../src/compositions/player";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * What the studio's player plays, as the detail says it (`player`): a version that moves with anything it plays, a
 * shape that moves with anything but its timed elements' times, and those times by scene and id, so the page patches
 * a retime into the player it shows instead of loading it again. And where the history stands (`history`), so an
 * edit's answer is all the page reads.
 */

describe("a file's times", () => {
  it("are its timed elements' by id, blank in its shape; a script's text, an element with no id and a scene's own root stay shape", () => {
    const html = `<div id="s1-root" data-composition-id="s1" data-start="0" data-duration="3"><div id="a" class="cue" data-start="1" data-duration="0.5" data-cue="caption">A</div><video data-start="0" data-media-start="2"></video><script>tl.to("#a", { x: 1 }, 0); const t = '<div id="b" data-start="4">';</script></div>`;
    const { shaped, times } = timesOf(html, "s1");
    expect(times).toEqual([{ scope: "s1", id: "a", attrs: { "data-start": "1", "data-duration": "0.5" } }]);
    expect(shaped).toContain(`<div id="a" class="cue" data-start="" data-duration="" data-cue="caption">`);
    expect(shaped).toContain(`<video data-start="0" data-media-start="2">`);
    expect(shaped).toContain(`'<div id="b" data-start="4">'`);
    // The scene's own root: its times are its host's when it plays, so they're neither listed nor shape.
    expect(shaped).toContain(`<div id="s1-root" data-composition-id="s1" data-start="" data-duration="">`);
    expect(timesOf(html.replace(`data-start="1"`, `data-start="1.25"`), "s1").shaped).toBe(shaped);
    expect(timesOf(html.replace(">A<", ">B<"), "s1").shaped).not.toBe(shaped);
  });
});

describe("the player document", () => {
  let engine: Engine;

  async function longShot(shots: string, id: string): Promise<void> {
    const dir = path.join(shots, id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 90 })));
    await writeFile(path.join(dir, "clip.mp4"), "0123456789");
    await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 90 }, (_, frame) => ({ frame, t: frame / 30 }))));
  }

  beforeEach(async () => {
    const made = await makeProducer();
    await longShot(made.shots, "long");
    await longShot(made.shots, "other");
    const store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
    engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null });
  });

  afterEach(async () => {
    await engine.close();
  });

  const json = async (method: "GET" | "PUT" | "POST" | "PATCH", url: string, payload?: unknown) => {
    const res = await engine.app.inject({ method, url, payload: payload as never });
    expect(res.statusCode, res.body).toBeLessThan(300);
    return res.json() as CompositionDetail & { composition?: CompositionDetail };
  };
  const cue = (id: string, start: number, duration: number, text = id) => ({ id, kind: "caption", start, duration, text, target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null });
  const timeOf = (d: CompositionDetail, scope: string, id: string) => d.player!.times.find((t) => t.scope === scope && t.id === id)?.attrs;

  async function cut(): Promise<CompositionDetail> {
    await json("POST", "/api/compositions", { name: "cut", shots: [{ producer: "t", shot: "long" }, { producer: "t", shot: "other" }] });
    return json("PUT", "/api/compositions/cut/cues", { slot: "long", cue: cue("late", 1.5, 0.5) });
  }

  it("keeps its shape through a cue retimed and a scene moved, its times saying where they are now", async () => {
    const before = await cut();
    expect(timeOf(before, "long", "late")).toEqual({ "data-start": "1.5", "data-duration": "0.5" });
    expect(timeOf(before, "", "other")).toMatchObject({ "data-start": "3" });

    const retimed = await json("PATCH", "/api/compositions/cut/elements", { slot: "long", id: "late", start: 1.2 });
    expect(retimed.player!.version).not.toBe(before.player!.version);
    expect(retimed.player!.shape).toBe(before.player!.shape);
    expect(timeOf(retimed, "long", "late")).toEqual({ "data-start": "1.2", "data-duration": "0.5" });

    const moved = await json("POST", "/api/compositions/cut/shots/other/move", { to: 0 });
    expect(moved.player!.version).not.toBe(retimed.player!.version);
    expect(timeOf(moved, "", "other")).toMatchObject({ "data-start": "0" });
    expect(timeOf(moved, "", "long")).toMatchObject({ "data-start": "3" });
  });

  it("changes its shape with anything else: a cue's words, a cue added", async () => {
    const before = await cut();
    const worded = await json("PUT", "/api/compositions/cut/cues", { slot: "long", cue: cue("late", 1.5, 0.5, "other words") });
    expect(worded.player!.shape).not.toBe(before.player!.shape);
    const added = await json("PUT", "/api/compositions/cut/cues", { slot: "other", cue: cue("more", 0.5, 1) });
    expect(added.player!.shape).not.toBe(worded.player!.shape);
    // Read again with nothing changed, it's the same document.
    expect((await json("GET", "/api/compositions/cut")).player).toEqual(added.player);
  });

  it("says what Undo would take back and Redo bring back, after each edit and each undo", async () => {
    const made = await cut();
    expect(made.history).toMatchObject({ undo: expect.any(String), redo: null });
    // The head is the composition's last entry in its edit log.
    expect(made.history!.head).toMatch(/^e-/);
    const retimed = await json("PATCH", "/api/compositions/cut/elements", { slot: "long", id: "late", start: 1.2 });
    expect(retimed.history!.head).not.toBe(made.history!.head);
    const undone = (await json("POST", "/api/compositions/cut/undo")).composition!;
    expect(undone.history).toMatchObject({ redo: retimed.history!.undo });
    expect(undone.history!.undo).toBe(made.history!.undo);
    // An undo is an entry of the log too: the head moves on, not back.
    expect(undone.history!.head).not.toBe(retimed.history!.head);
    expect(undone.history!.head).not.toBe(made.history!.head);
    expect(timeOf(undone, "long", "late")).toEqual({ "data-start": "1.5", "data-duration": "0.5" });
  });
});
