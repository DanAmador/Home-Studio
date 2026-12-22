import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { PrepRecipe } from "@homestudio/contract/prep";
import type { NamedTrackQuery, TrackEdits } from "@homestudio/contract/tracks";
import { PrepCatalog } from "../src/prep/catalog";
import { planPrep } from "../src/prep/plan";
import { PrepRunner } from "../src/prep/runner";
import { emptyEdits } from "../src/tracks/edits";
import { fixtureLibrary, manifest, NUMBERS, numbersManifest, SUMS, sumsManifest, writeModule } from "./prep-fixtures";

/**
 * A step that takes a saved query (`from: { spans: "query:totals" }`, ticket 162): the runner evaluates the query over
 * the recording's tracks just before the step runs, hands its spans as a JSON file, and keys the step on the query's
 * definition, its params and the tracks it read, so a moved bar marks the step stale and never runs it on its own.
 */

const REC = "inbox/clip.mp4";
let f: Awaited<ReturnType<typeof fixtureLibrary>>;
let runner: PrepRunner;
let saved: TrackEdits["params"];
const meta = (name: string) => path.join(f.root, "inbox", ".meta", `clip.mp4.${name}`);
const json = async <T>(file: string) => JSON.parse(await readFile(file, "utf8")) as T;

/** echo.fake: writes the spans it was handed, and what the file's name said. */
const ECHO = `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(process.env.RUN_LOG, "echo\\n");
const input = req.inputs.spans;
writeFileSync(req.outputs.echo, JSON.stringify({ input: input && { kind: input.kind }, spans: input ? JSON.parse(readFileSync(input.file, "utf8")) : null }));
console.log(JSON.stringify({ done: {} }));
`;
const echoManifest = () =>
  manifest({
    id: "echo.fake",
    takes: [{ name: "spans", kind: "events", optional: true }],
    makes: [{ name: "echo", kind: "artifact", format: "echo" }],
  });

/** The events the sums track holds (0 to bucket-scaled 200 s), kept when at least `min` long. */
const totals: NamedTrackQuery = {
  id: "totals",
  handle: "totals",
  returns: "spans",
  params: { min: { value: 1, min: 0 } },
  query: { op: "minLength", of: { op: "spans", track: "sums", labels: ["total"] }, seconds: { param: "min" } },
};

/** echo is listed first on purpose: reading the sums track makes it wait for the step that makes it. */
const recipe = (count: Record<string, unknown> = { scale: 2 }): PrepRecipe => ({
  id: "fake",
  name: "Fake",
  queries: [totals],
  steps: [
    { id: "heard", capability: "echo", from: { spans: "query:totals" } },
    { id: "count", capability: "numbers", params: count },
    { id: "total", capability: "sums" },
  ],
});

beforeEach(async () => {
  f = await fixtureLibrary();
  saved = {};
  await writeModule(f.modules, numbersManifest(), NUMBERS);
  await writeModule(f.modules, sumsManifest(), SUMS);
  await writeModule(f.modules, echoManifest(), ECHO);
  const catalog = new PrepCatalog({ folders: [f.modules] });
  await catalog.scan();
  runner = new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog, edits: async (rec) => ({ ...emptyEdits(rec), params: saved }) });
});

const states = (r: Awaited<ReturnType<PrepRunner["run"]>>) => Object.fromEntries(r.steps.map((s) => [s.id, s.hit ? "hit" : s.state]));

describe("a step fed by a saved query", () => {
  it("plans after the steps that make the tracks the query reads, whatever the recipe's order", async () => {
    const plan = planPrep(recipe(), { kind: "video" }, runner.view());
    expect(plan.errors).toEqual([]);
    expect(plan.steps.map((s) => s.id)).toEqual(["count", "total", "heard"]);
    expect(plan.steps.find((s) => s.id === "heard")!.needs).toEqual(["total"]);
  });

  it("is handed the query's spans as a JSON file, and the file is gone when the step has run", async () => {
    const first = await runner.run(REC, recipe());
    expect(states(first)).toEqual({ count: "done", total: "done", heard: "done" });
    expect(await json(meta("echo.json"))).toEqual({ input: { kind: "events" }, spans: [{ start: 0, end: 200, label: "total", ids: ["e1"] }] });
    expect(existsSync(path.join(f.cacheDir, "prep", "inbox", "clip.mp4", "queries-heard"))).toBe(false);
  });

  it("is a hit while the query and what it read are the same, and early cutoff holds above it", async () => {
    await runner.run(REC, recipe());
    await f.ran();
    expect(states(await runner.run(REC, recipe()))).toEqual({ count: "hit", total: "hit", heard: "hit" });
    // A note on the count step changes its key and not what it wrote: the query reads the same bytes.
    expect(states(await runner.run(REC, recipe({ scale: 2, note: "x" })))).toEqual({ count: "done", total: "hit", heard: "hit" });
    expect(await f.ran()).toEqual(["numbers"]);
  });

  it("goes stale when the owner moves the query's param, and runs only when asked", async () => {
    await runner.run(REC, recipe());
    await f.ran();
    saved = { totals: { min: 500 } };
    // Nothing ran by itself; a preview says what would.
    expect(await f.ran()).toEqual([]);
    const preview = await runner.preview(REC, recipe());
    expect(states(preview)).toEqual({ count: "hit", total: "hit", heard: "queued" });
    const again = await runner.run(REC, recipe());
    expect(states(again)).toEqual({ count: "hit", total: "hit", heard: "done" });
    expect(await json(meta("echo.json"))).toMatchObject({ spans: [] });
    expect(await f.ran()).toEqual(["echo"]);
  });

  it("runs again when the track the query reads has changed, and when the query's definition has", async () => {
    await runner.run(REC, recipe());
    await f.ran();
    expect(states(await runner.run(REC, recipe({ scale: 4 })))).toEqual({ count: "done", total: "done", heard: "done" });
    expect(await json(meta("echo.json"))).toMatchObject({ spans: [{ start: 0, end: 400, label: "total", ids: ["e1"] }] });
    const edited: PrepRecipe = { ...recipe({ scale: 4 }), queries: [{ ...totals, query: { op: "minLength", of: { op: "spans", track: "sums", labels: ["total"] }, seconds: 300 } }] };
    expect(states(await runner.run(REC, edited))).toEqual({ count: "hit", total: "hit", heard: "done" });
    // Both ran, and it was the step's own key that said so.
    expect(await f.ran()).toEqual(["numbers", "sums", "echo", "echo"]);
  });

  it("fails the step, naming the query, when it can't be read, and runs nothing", async () => {
    const missing: PrepRecipe = { ...recipe(), queries: [] };
    const none = await runner.run(REC, missing);
    expect(states(none)).toEqual({ count: "done", total: "done", heard: "failed" });
    expect(none.steps.find((s) => s.id === "heard")!.error).toMatch(/saved query "@totals".*no query "@totals"/);

    const onCurve: PrepRecipe = { ...recipe(), queries: [{ ...totals, returns: "curve", query: { op: "channel", track: "sums", label: "total" } }] };
    const curve = await runner.run(REC, onCurve);
    expect(curve.steps.find((s) => s.id === "heard")!.state).toBe("failed");
    expect(await f.ran()).toEqual(["numbers", "sums"]);
  });
});
