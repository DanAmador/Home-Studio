import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CompositionDetail, FilmJob, NodesAnswer } from "@homestudio/contract/api";
import { hyperframesLint } from "../src/compositions/check";
import { resolveConfig } from "../src/config";
import { linkRefs } from "../src/refs";
import { createEngine, type Engine } from "../src/server";
import type { CallTool, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { LABEL } from "../src/workflows/nodes/row-of-takes";
import { FakeProducer } from "./fake-producer";
import { makeStore, manifest } from "./fixtures";

/**
 * Row of takes (733), on a throwaway store: takes landed by the film queue as a producer lands them (clip, data track,
 * manifest with a `label`), put in a row in a new 9:16 composition copied from a plain template.
 */

let engine: Engine;
let store: string;
let shots: string;

const call: CallTool = async (name, args) => {
  const tool = engine.operations.tools(true).find((t) => t.name === name)!;
  const { status, body } = await tool.call(args, "localhost:80");
  if (status >= 300) throw new Error(`${name} ${status}: ${JSON.stringify(body)}`);
  return body;
};
const node = BUILTINS.find((n) => n.id === "row-of-takes")!;
const film = BUILTINS.find((n) => n.id === "film")!;
const ctx = { call, ask: null, file: async () => "" };
const detail = async (name: string) => (await engine.app.inject({ method: "GET", url: `/api/compositions/${name}` })).json() as CompositionDetail;
const tl = async (name: string) => (await call("timeline", { name })) as { width: number; height: number; scenes: { slot: string; shot: string; seconds: number; cues: { id: string; text: string }[] }[] };

/** Films `shot` through the film queue, as the grid's Film does, and answers the takes the Film step makes of its job. */
async function filmed(shot: string, parameters: Record<string, unknown>): Promise<Ref[]> {
  const res = await engine.app.inject({ method: "POST", url: "/api/films", payload: { producer: "game", recipe: "pair", parameters, shot } });
  expect(res.statusCode).toBe(202);
  const id = (res.json() as FilmJob).id;
  for (let i = 0; i < 300; i++) {
    const job = (await engine.app.inject({ method: "GET", url: "/api/films" })).json() as FilmJob[];
    const mine = job.find((j) => j.id === id)!;
    if (mine.state === "done") return (await film.outputs(mine, {}, call)).shots as Ref[];
    expect(["queued", "checking", "filming"]).toContain(mine.state);
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`${shot} never landed`);
}

/**
 * The plain template this ticket ships for testing: an ordinary 9:16 composition of one sample take with one label cue that
 * reads the scene's `label` variable, made with the studio's own tools, so the owner restyles it in the studio.
 */
async function plainTemplate(name: string, sample: Ref): Promise<void> {
  await call("create_composition", { name, shots: [], width: 1080, height: 1920 });
  const { shotsInOrder } = (await call("add_shots", { name, shots: [{ producer: "game", shot: sample.id }] })) as CompositionDetail;
  const slot = shotsInOrder[0]!.slot;
  await call("set_cue", { name, slot, cue: { id: `${slot}-label`, kind: "caption", start: 0, duration: shotsInOrder[0]!.seconds, text: "Take", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "top" } });
  await call("edit_cue_element", { name, slot, id: `${slot}-label`, props: { "var-text": LABEL } });
}

let takes: Ref[];

beforeAll(async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-row-of-takes-")));
  shots = path.join(dir, "video", "shots");
  await mkdir(shots, { recursive: true });
  const clip = path.join(dir, "clip.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=1", "-pix_fmt", "yuv420p", clip]);
  // The producer lands a take as the game does: its clip, its data track and its manifest, with the name it gives the take.
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "game");
  fake.filmAnswer = async (req) => {
    await mkdir(req.folder, { recursive: true });
    const { label, ...parameters } = req.parameters as { label?: string };
    const m = manifest({ recipe: req.recipe, parameters, width: 320, height: 180, frames: 30, ...(label ? { label, result: { status: "worked" } } : {}) });
    await writeFile(path.join(req.folder, "manifest.json"), JSON.stringify(m));
    await copyFile(clip, path.join(req.folder, "clip.mp4"));
    await writeFile(path.join(req.folder, "data.json"), JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ frame: i, t: i / 30 }))));
    return { state: "done", folder: req.folder, manifest: m };
  };
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "game", adapter: "fake", path: dir, shotsDir: shots }] }, dir, {});
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null });
  // Three cells of a grid, the second with no name of its own; and a sample take for the template.
  takes = [
    ...(await filmed("range-grid/blast-bat", { card: "Blast", label: "Blast on Bat" })),
    ...(await filmed("range-grid/ice-sword", { card: "Ice" })),
    ...(await filmed("range-grid/fire-axe", { card: "Fire", label: "Fire Axe" })),
  ];
  await plainTemplate("short-template", (await filmed("sample", { label: "Sample" }))[0]!);
}, 120_000);

afterAll(() => engine?.close());

describe("the row of takes step", () => {
  it("makes one 9:16 composition of three takes in order, each scene the whole take with its label on screen, and it lints clean", async () => {
    expect(takes.map((t) => t.id)).toEqual(["range-grid/blast-bat", "range-grid/ice-sword", "range-grid/fire-axe"]);
    const template = JSON.stringify(await tl("short-template"));
    const made = (await node.run!({ shots: takes }, { template: "short-template" }, ctx)).composition as Ref;
    expect(made).toEqual({ kind: "composition", id: "short-template-row", data: { template: "short-template", shots: takes.map((t) => t.id) } });

    const out = await tl(made.id);
    expect([out.width, out.height]).toEqual([1080, 1920]);
    // The template's sample is gone; the three takes play in the order given, each whole (1 s of a 1 s clip).
    expect(out.scenes.map((s) => s.shot)).toEqual(takes.map((t) => t.id));
    expect(out.scenes.map((s) => s.seconds)).toEqual([1, 1, 1]);
    // Each scene's label: the take's own name, else its case's; shown by a cue reading the variable, shaped like the template's.
    const scenes = (await detail(made.id)).shotsInOrder;
    expect(scenes.map((s) => s.values[LABEL])).toEqual(["Blast on Bat", "ice-sword", "Fire Axe"]);
    for (const s of scenes) {
      expect(s.variables.find((v) => v.id === LABEL)).toMatchObject({ type: "string" });
      const label = s.elements.filter((e) => e.props["var-text"] === LABEL);
      expect(label, s.slot).toHaveLength(1);
      expect(s.cues.find((c) => c.id === label[0]!.id)).toMatchObject({ kind: "caption", start: 0, duration: 1, text: s.values[LABEL], textAt: "top" });
    }
    // The template is as it was.
    expect(JSON.stringify(await tl("short-template"))).toBe(template);

    // HyperFrames' own lint of the new composition's files finds no error.
    const folder = path.join(store, "compositions", made.id);
    const unlink = await linkRefs(folder, { shots: () => shots, library: () => path.join(store, "library"), composition: (n) => path.join(store, "compositions", n) });
    const findings = await hyperframesLint(folder).finally(unlink);
    expect(findings.filter((f) => f.severity === "error")).toEqual([]);
  }, 120_000);

  it("run again with the same takes, makes a second composition and leaves the first as it was", async () => {
    const first = JSON.stringify(await tl("short-template-row"));
    const head = (await detail("short-template-row")).history?.head;
    const again = (await node.run!({ shots: takes }, { template: "short-template" }, ctx)).composition as Ref;
    expect(again.id).toBe("short-template-row-2");
    expect((await tl(again.id)).scenes.map((s) => s.shot)).toEqual(takes.map((t) => t.id));
    expect(JSON.stringify(await tl("short-template-row"))).toBe(first);
    expect((await detail("short-template-row")).history?.head).toBe(head);
  }, 120_000);

  it("keeps a template's cards, the takes where its footage was; a template with no label cue gets a plain one", async () => {
    const card = `<template id="outro">
  <div id="outro-root" data-composition-id="outro" data-width="1080" data-height="1920"><h2 id="outro-words">Follow</h2></div>
  <script>window.__timelines["outro"] = gsap.timeline({ paused: true });</script>
</template>`;
    await call("create_composition", { name: "carded", shots: [], width: 1080, height: 1920 });
    await call("add_shots", { name: "carded", shots: [{ producer: "game", shot: "sample" }] });
    await call("add_authored_scene", { name: "carded", slot: "outro", html: card, seconds: 1 });
    const made = (await node.run!({ shots: takes.slice(0, 2) }, { template: "carded" }, ctx)).composition as Ref;
    const out = await tl(made.id);
    expect(out.scenes.map((s) => s.shot ?? s.slot)).toEqual(["range-grid/blast-bat", "range-grid/ice-sword", expect.anything()]);
    expect(out.scenes[2]!.slot).toBe("outro");
    expect((await detail(made.id)).shotsInOrder[0]!.cues.find((c) => c.text === "Blast on Bat")).toMatchObject({ textAt: "bottom" });
  }, 120_000);

  it("creates a plain 1080x1920 template by default when the store has none, without overwriting an existing one", async () => {
    const made = (await node.run!({ shots: takes }, { template: "auto-template" }, ctx)).composition as Ref;
    expect(made.id).toBe("auto-template-row");
    const tpl = await tl("auto-template");
    expect([tpl.width, tpl.height]).toEqual([1080, 1920]);
    expect(tpl.scenes).toHaveLength(1);
    const tplScene = (await detail("auto-template")).shotsInOrder[0]!;
    expect(tplScene.elements.filter((e) => e.props["var-text"] === LABEL)).toHaveLength(1);
    expect(tplScene.cues.find((c) => c.id === `${tplScene.slot}-label`)).toMatchObject({ kind: "caption", textAt: "top" });

    // Running again uses the existing template without overwriting it.
    const before = JSON.stringify(await tl("auto-template"));
    const again = (await node.run!({ shots: takes }, { template: "auto-template" }, ctx)).composition as Ref;
    expect(again.id).toBe("auto-template-row-2");
    expect(JSON.stringify(await tl("auto-template"))).toBe(before);
  }, 120_000);

  it("refuses no takes, and a missing template when createTemplate is false; leaves no empty template if the sample shot is missing", async () => {
    await expect(node.run!({ shots: [] }, { template: "short-template" }, ctx)).rejects.toThrow(/No takes/);
    await expect(node.run!({ shots: takes }, { template: "nope", createTemplate: false }, ctx)).rejects.toThrow(/404/);
    await expect(node.run!({ shots: [{ ...takes[0]!, id: "missing/shot" }] }, { template: "broken-template" }, ctx)).rejects.toThrow(/404/);
    expect((await engine.app.inject({ method: "GET", url: "/api/compositions/broken-template" })).statusCode).toBe(404);
  });

  it("is on the steps shelf with a version", async () => {
    const { nodes } = (await engine.app.inject({ method: "GET", url: "/api/nodes" })).json() as NodesAnswer;
    const shelf = nodes.find((n) => n.id === "row-of-takes");
    expect(shelf).toMatchObject({ name: "Row of takes", version: "1.3.0" });
    expect(shelf?.hidden).toBeFalsy();
  });
});
