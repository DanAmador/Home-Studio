import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { outputNameProblem, type PrepRecipe } from "@homestudio/contract/prep";
import { PrepCatalog, validateManifest } from "../src/prep/catalog";
import { PrepError, PrepPlanError } from "../src/prep/errors";
import { validateRecipe } from "../src/prep/recipes";
import { PrepRunner } from "../src/prep/runner";
import { fixtureLibrary, manifest, NUMBERS, numbersManifest, writeModule } from "./prep-fixtures";

/**
 * An output's name is a sidecar's, one segment of a file's name beside the recording (prep-recipes#176 F5): a step's
 * `outputs` or a module's make can't name a path out of `.meta/` (over a composition's index.json), nor a sidecar the
 * engine keeps (the record, the track index, the film) or the library reads (info, peaks, transcript) unless it is
 * that sidecar's own capability. The runner asserts it once more before it writes.
 */

const recipeWith = (outputs: Record<string, string>, capability = "numbers"): unknown => ({ id: "x", name: "X", steps: [{ id: "count", capability, outputs }] });

describe("output names", () => {
  it("are slug segments, never the engine's own sidecars, and the library's only for their own capability", () => {
    expect(outputNameProblem("laughs-2", "audio-events")).toBeNull();
    expect(outputNameProblem("transcript", "words")).toBeNull();
    for (const bad of ["/..", "../x", "a/b", "A", "-x", "x.y", "", " x"]) expect(outputNameProblem(bad, "numbers"), bad).toMatch(/isn't an output's name/);
    for (const engine of ["prep", "tracks", "film"]) expect(outputNameProblem(engine, "numbers")).toMatch(/engine's own sidecar/);
    expect(outputNameProblem("info", "numbers")).toMatch(/library's probe sidecar/);
    expect(outputNameProblem("transcript", "sections")).toMatch(/library's words sidecar/);
  });

  it("a prep that renames an output out of .meta or onto info.json is refused as it is saved", () => {
    expect(validateRecipe(recipeWith({ numbers: "/../../compositions/teaser/index" }))).toMatch(/^steps\[0\]\.outputs\.numbers: .*isn't an output's name/);
    expect(validateRecipe(recipeWith({ numbers: "info" }))).toMatch(/library's probe sidecar/);
    expect(validateRecipe(recipeWith({ numbers: "tracks" }))).toMatch(/engine's own sidecar/);
    expect(validateRecipe(recipeWith({ numbers: "numbers-b" }))).not.toBeTypeOf("string");
    expect(validateRecipe(recipeWith({ transcript: "transcript" }, "words"))).not.toBeTypeOf("string");
  });

  it("a module that makes a reserved name, or a name a built-in of another capability makes, is listed with its error", async () => {
    expect(validateManifest(manifest({ id: "laughs.fake", makes: [{ name: "info", kind: "artifact", format: "info" }] }))).toMatch(/^makes\[0\]\.name: .*library's probe sidecar/);
    expect(validateManifest(manifest({ id: "laughs.fake", makes: [{ name: "film", kind: "artifact", format: "film" }] }))).toMatch(/engine's own sidecar/);
    expect(validateManifest(manifest({ id: "words.whisper", makes: [{ name: "transcript", kind: "words" }] }))).not.toBeTypeOf("string");

    const f = await fixtureLibrary();
    await writeModule(path.join(f.base, "builtin"), manifest({ id: "audio.ffmpeg", makes: [{ name: "pcm-16k-mono", kind: "artifact", format: "pcm-16k-mono", ext: "wav", transient: true }], run: { builtin: "audio" } }));
    await writeModule(f.modules, manifest({ id: "laughs.fake", makes: [{ name: "pcm-16k-mono", kind: "artifact", format: "x" }] }), "");
    await writeModule(f.modules, manifest({ id: "audio.sox", makes: [{ name: "pcm-16k-mono", kind: "artifact", format: "pcm-16k-mono", ext: "wav", transient: true }] }), "");
    const catalog = new PrepCatalog({ builtin: [path.join(f.base, "builtin")], folders: [f.modules] });
    const entries = await catalog.scan();
    expect(entries.find((e) => e.id === "laughs.fake")?.error).toMatch(/makes "pcm-16k-mono", which the built-in audio module makes/);
    expect(entries.find((e) => e.id === "audio.sox")?.error).toBeNull();
  });

  it("a prep file edited by hand with an escaping name doesn't plan, and nothing is written outside .meta", async () => {
    const f = await fixtureLibrary();
    await writeModule(f.modules, numbersManifest(), NUMBERS);
    const catalog = new PrepCatalog({ folders: [f.modules] });
    await catalog.scan();
    const runner = new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog });
    const recipe = recipeWith({ numbers: "/../../escape" }) as PrepRecipe;
    await expect(runner.run("inbox/clip.mp4", recipe)).rejects.toBeInstanceOf(PrepPlanError);
    expect(await f.ran()).toEqual([]);
    expect(existsSync(path.join(f.root, "inbox", "escape.json"))).toBe(false);
  });

  it("the runner refuses to write an output whose name escapes .meta, whatever let it through", async () => {
    const f = await fixtureLibrary();
    const dir = await writeModule(f.modules, numbersManifest(), NUMBERS);
    // A catalog that never checked its manifest: the make's own name is a path.
    const bad = numbersManifest({ makes: [{ name: "/../../escape", kind: "artifact", format: "numbers" }] });
    const catalog = { where: "here", capabilities: () => ["numbers"], candidates: (cap: string) => (cap === "numbers" ? [{ manifest: bad, dir, runs: { ok: true as const, why: "runs here" } }] : []) };
    const runner = new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog: catalog as unknown as PrepCatalog });
    const err = await runner.run("inbox/clip.mp4", { id: "x", name: "X", steps: [{ id: "count", capability: "numbers" }] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PrepError);
    expect((err as Error).message).toMatch(/outside \.meta\//);
    expect(await f.ran()).toEqual([]);
    expect(existsSync(path.join(f.root, "inbox", "escape.json"))).toBe(false);
  });
});
