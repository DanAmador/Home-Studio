import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { PrepRecipe, PrepRecord } from "@homestudio/contract/prep";
import { PrepCatalog } from "../src/prep/catalog";
import { PrepRunner } from "../src/prep/runner";
import { fixtureLibrary, manifest, NUMBERS, numbersManifest, until, writeModule } from "./prep-fixtures";

/**
 * A recording moved or removed while something preps it (prep-recipes#176 F8): no run of it commits under the name it
 * had, not an inline one a page read started (which the lane never cancels), nor a module that outlives its cancel;
 * and a sidecar is adopted only beside the file its record was written for, never a new recording's of the same name.
 */

const REC = "inbox/clip.mp4";

describe("PrepRunner.retire and adoption", () => {
  it("stops an inline run of a recording that is moved or removed, and it commits nothing even when its module goes on", async () => {
    const f = await fixtureLibrary();
    const builtin = path.join(f.base, "builtin");
    await writeModule(builtin, manifest({ id: "slow.fake", run: { builtin: "slow" } }));
    const catalog = new PrepCatalog({ builtin: [builtin] });
    await catalog.scan();
    let started = false;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const runner = new PrepRunner({
      library: f.library,
      root: f.root,
      cacheDir: f.cacheDir,
      catalog,
      builtins: {
        // It doesn't listen for the cancel: it writes its output and says done whatever happens.
        slow: async (request, line) => {
          started = true;
          await released;
          await writeFile(request.outputs.slow!, "{}");
          line({ done: {} });
        },
      },
    });
    const recipe: PrepRecipe = { id: "r", name: "R", steps: [{ id: "slow", capability: "slow" }] };
    const inline = runner.ensure(REC, recipe, "slow");
    await until(() => started, 5000, "the step to start");
    await runner.retire(REC);
    release();
    expect((await inline).state).toBe("cancelled");
    const meta = path.join(f.root, "inbox", ".meta");
    expect(existsSync(path.join(meta, "clip.mp4.slow.json"))).toBe(false);
    expect(existsSync(path.join(meta, "clip.mp4.slow.json.part"))).toBe(false);
    expect(existsSync(path.join(meta, "clip.mp4.prep.json"))).toBe(false);

    // A run that begins after it commits as usual.
    started = false;
    expect((await runner.ensure(REC, recipe, "slow")).state).toBe("done");
    expect(existsSync(path.join(meta, "clip.mp4.slow.json"))).toBe(true);
  });

  it("makes a step once when another run finished it after this one began", async () => {
    const f = await fixtureLibrary();
    const builtin = path.join(f.base, "builtin");
    for (const id of ["first", "clean"]) await writeModule(builtin, manifest({ id: `${id}.fake`, capability: id, run: { builtin: id }, makes: [{ name: id, kind: "json", format: "json" }] }));
    const catalog = new PrepCatalog({ builtin: [builtin] });
    await catalog.scan();
    let [begun, cleaned] = [false, 0];
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const runner = new PrepRunner({
      library: f.library,
      root: f.root,
      cacheDir: f.cacheDir,
      catalog,
      builtins: {
        first: async (request, line) => {
          begun = true;
          await released;
          await writeFile(request.outputs.first!, "{}");
          line({ done: {} });
        },
        clean: async (request, line) => {
          // The first time it can't yet, as one that waits for a download: that is noted too.
          if (++cleaned === 1) throw new Error("Not yet.");
          await writeFile(request.outputs.clean!, "{}");
          line({ done: {} });
        },
      },
    });
    const recipe: PrepRecipe = { id: "r", name: "R", steps: [{ id: "first", capability: "first" }, { id: "clean", capability: "clean" }] };
    expect((await runner.ensure(REC, recipe, "clean")).state).toBe("failed");
    const whole = runner.run(REC, recipe);
    await until(() => begun, 5000, "the first step to start");
    expect((await runner.ensure(REC, recipe, "clean")).state).toBe("done");
    release();
    expect((await whole).steps.map((s) => [s.id, s.state, s.hit])).toEqual([["first", "done", false], ["clean", "done", true]]);
    expect(cleaned).toBe(2);
  });

  it("adopts a sidecar only beside the file its record was written for", async () => {
    const f = await fixtureLibrary();
    await writeModule(f.modules, numbersManifest(), NUMBERS);
    const catalog = new PrepCatalog({ folders: [f.modules] });
    await catalog.scan();
    const runner = new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog });
    const recipe = (id: string): PrepRecipe => ({ id, name: id, steps: [{ id: "count", capability: "numbers", params: { scale: 2 } }] });
    const numbers = path.join(f.root, "inbox", ".meta", "clip.mp4.numbers.json");
    await runner.run(REC, recipe("first"));
    expect(await f.ran()).toEqual(["numbers"]);
    expect(JSON.parse(await readFile(numbers, "utf8"))).toEqual({ n: 2000 });
    expect((JSON.parse(await readFile(path.join(f.root, "inbox", ".meta", "clip.mp4.prep.json"), "utf8")) as PrepRecord).recording).toMatchObject({ size: 1000 });

    // Another recording under the same name (its predecessor's sidecars left behind), prepped by another prep: nothing of the old one is taken for it.
    await writeFile(f.real, Buffer.alloc(2000, 1));
    const second = await runner.run(REC, recipe("second"));
    expect(second.steps[0]).toMatchObject({ state: "done", hit: false });
    expect(await f.ran()).toEqual(["numbers"]);
    expect(JSON.parse(await readFile(numbers, "utf8"))).toEqual({ n: 4000 });

    // A library from before preps (sidecars, no record) still adopts what it has.
    await rm(path.join(f.root, "inbox", ".meta", "clip.mp4.prep.json"));
    const adopted = await runner.run(REC, recipe("third"));
    expect(adopted.steps[0]).toMatchObject({ state: "done", hit: true });
    expect(await f.ran()).toEqual([]);
  });
});
