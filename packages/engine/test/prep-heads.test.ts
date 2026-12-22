import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { PrepRecipe, PrepRecord } from "@homestudio/contract/prep";
import type { TrackIndex } from "@homestudio/contract/tracks";
import { PrepCatalog } from "../src/prep/catalog";
import { PrepRunner } from "../src/prep/runner";
import { loadTracks } from "../src/tracks/body";
import { fixtureLibrary, manifest, NUMBERS, numbersManifest, SUMS, sumsManifest, writeModule } from "./prep-fixtures";

/**
 * The heads the runner writes into `.tracks.json` (prep-recipes#180): a curve's hop, start and frames and a regions
 * track's fps and sampleFps are what the module says in its done line, else what the body shows; and a prep.json that
 * is empty or isn't JSON is no record, with a warning, not a run that throws.
 */

const REC = "inbox/clip.mp4";
let f: Awaited<ReturnType<typeof fixtureLibrary>>;
let warned: string[];
const meta = (name: string) => path.join(f.root, "inbox", ".meta", `clip.mp4.${name}`);
const index = async () => JSON.parse(await readFile(meta("tracks.json"), "utf8")) as TrackIndex;

const HEAD = `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
const say = (line) => console.log(JSON.stringify(line));
`;
/** Two channels of 6 frames each, 0.5 s a frame from 0.25 s, and says so. */
const SAYS = HEAD + `
writeFileSync(req.outputs.level, Buffer.from([1,2,3,4,5,6, 7,8,9,10,11,12]));
say({ done: { labels: { level: ["a", "b"] }, tracks: { level: { hop: 0.5, start: 0.25, frames: 6 } } } });
`;
/** The same body and no word of its shape. */
const SILENT = HEAD + `
writeFileSync(req.outputs.level, Buffer.from([1,2,3,4,5,6, 7,8,9,10,11,12]));
say({ done: { labels: { level: ["a", "b"] } } });
`;
const REGIONS = HEAD + `
writeFileSync(req.outputs.people, JSON.stringify({ fps: 25, width: 1920, height: 1080, parameters: { sampleFps: 5, frames: 250 }, rows: [{ frame: 0, regions: { P1: [0, 0, 1, 1] } }] }));
say({ done: { labels: { people: ["P1"] } } });
`;

const level = (id: string) => manifest({ id, capability: "level", takes: [{ name: "recording", kind: "recording" }], makes: [{ name: "level", kind: "curve", ext: "u8", labels: ["a", "b"] }] });
const people = manifest({ id: "people.fake", takes: [{ name: "recording", kind: "recording" }], makes: [{ name: "people", kind: "regions", labels: ["P1"] }] });

async function build(modules: [ReturnType<typeof manifest>, string][]): Promise<PrepRunner> {
  f = await fixtureLibrary();
  warned = [];
  for (const [m, script] of modules) await writeModule(f.modules, m, script);
  const catalog = new PrepCatalog({ folders: [f.modules] });
  await catalog.scan();
  return new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog, warn: (m) => warned.push(m) });
}
const one = (capability: string, id: string): PrepRecipe => ({ id: "heads", name: "Heads", steps: [{ id, capability }] });

describe("the heads the runner writes", () => {
  it("takes a curve's hop, start and frames from the module's done line", async () => {
    const runner = await build([[level("level.says"), SAYS]]);
    expect((await runner.run(REC, one("level", "level"))).steps.map((s) => s.state)).toEqual(["done"]);
    expect((await index()).tracks[0]).toMatchObject({ id: "level", kind: "curve", labels: ["a", "b"], hop: 0.5, start: 0.25, frames: 6 });
    expect((await loadTracks(path.dirname(meta("x")), REC, 12)).heads[0]).toMatchObject({ hop: 0.5, start: 0.25, frames: 6 });
  });

  it("reads a curve's frames off the body when the module says nothing, and leaves the hop to the reader's 0.04 s", async () => {
    const runner = await build([[level("level.silent"), SILENT]]);
    await runner.run(REC, one("level", "level"));
    const head = (await index()).tracks[0]!;
    expect(head).toMatchObject({ kind: "curve", frames: 6 });
    expect(head).not.toHaveProperty("hop");
    expect((await loadTracks(path.dirname(meta("x")), REC, 12)).heads[0]).toMatchObject({ hop: 0.04, start: 0, frames: 6 });
  });

  it("keeps a curve's hop and start when its step is adopted again with no word from the module (comedy-pass 512)", async () => {
    const runner = await build([[level("level.says"), SAYS]]);
    await runner.run(REC, one("level", "level"));
    // No record: the step's output beside the recording is adopted, its module not run, so nothing says its shape again.
    await writeFile(meta("prep.json"), "");
    expect((await runner.run(REC, one("level", "level"))).steps.map((s) => [s.state, s.hit])).toEqual([["done", true]]);
    expect((await index()).tracks[0]).toMatchObject({ id: "level", hop: 0.5, start: 0.25, frames: 6 });
  });

  it("takes a regions track's fps and sampleFps from its body", async () => {
    const runner = await build([[people, REGIONS]]);
    await runner.run(REC, one("people", "people"));
    expect((await index()).tracks[0]).toMatchObject({ kind: "regions", fps: 25, sampleFps: 5 });
  });
});

describe("a tracks.json that is empty or half-written (prep-recipes#181 D3)", () => {
  it("is made again from every step the record says is done, not from the one being written alone", async () => {
    const PACE = HEAD + `
writeFileSync(req.outputs.pace, Buffer.from([9,8,7,6]));
say({ done: { labels: { pace: ["p"] } } });
`;
    const pace = manifest({ id: "pace.fake", capability: "pace", takes: [{ name: "recording", kind: "recording" }], makes: [{ name: "pace", kind: "curve", ext: "u8", labels: ["p"] }], params: { type: "object", properties: { n: { type: "number", default: 1 } } } });
    const runner = await build([[level("level.says"), SAYS], [pace, PACE]]);
    const recipe = (n: number): PrepRecipe => ({ id: "two", name: "Two", steps: [{ id: "level", capability: "level" }, { id: "pace", capability: "pace", params: { n } }] });
    await runner.run(REC, recipe(1));
    expect((await index()).tracks.map((t) => t.id).sort()).toEqual(["level", "pace"]);
    for (const damaged of ["", "{\"recording\":\"inbox/cl"]) {
      await writeFile(meta("tracks.json"), damaged);
      // The level step is a hit (it writes no heads); the pace step runs again (its params moved) and writes the index.
      const again = await runner.run(REC, recipe(damaged ? 3 : 2));
      expect(again.steps.map((s) => [s.id, s.state, s.hit ?? false])).toEqual([["level", "done", true], ["pace", "done", false]]);
      const rebuilt = await index();
      expect(rebuilt.tracks.map((t) => t.id).sort()).toEqual(["level", "pace"]);
      expect(rebuilt.tracks.find((t) => t.id === "level")).toMatchObject({ kind: "curve", labels: ["a", "b"], frames: 6, made: { module: "level.says" } });
    }
  });
});

describe("a prep.json that is empty or isn't JSON", () => {
  it("is no record: the run goes on, says so, and writes a good one", async () => {
    const runner = await build([[numbersManifest(), NUMBERS], [sumsManifest(), SUMS]]);
    const recipe: PrepRecipe = { id: "fake", name: "Fake", steps: [{ id: "count", capability: "numbers", params: { scale: 2 } }, { id: "total", capability: "sums" }] };
    await runner.run(REC, recipe);
    for (const damaged of ["", "{\"version\":1,\"rec"]) {
      await writeFile(meta("prep.json"), damaged);
      warned.length = 0;
      // No record, but the sidecars are beside the recording: they are adopted, as a library from before preps is.
      expect((await runner.preview(REC, recipe)).steps.map((s) => s.state)).toEqual(["done", "done"]);
      expect(warned.join("\n")).toContain("taken as no record");
      const again = await runner.run(REC, recipe);
      expect(again.steps.map((s) => [s.state, s.hit])).toEqual([["done", true], ["done", true]]);
      expect(JSON.parse(await readFile(meta("prep.json"), "utf8")) as PrepRecord).toMatchObject({ version: 1, recipe: "fake", steps: { count: { state: "done" }, total: { state: "done" } } });
    }
  });
});
