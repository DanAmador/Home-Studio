import path from "node:path";
import { describe, expect, it } from "vitest";
import type { PrepModuleManifest, PrepRecipe } from "@homestudio/contract/prep";
import { PrepCatalog, validateManifest, type Candidate } from "../src/prep/catalog";
import { planPrep } from "../src/prep/plan";
import { resolveCapability, viewOf } from "../src/prep/resolve";
import { fixtureLibrary, manifest, numbersManifest, sumsManifest, writeModule } from "./prep-fixtures";

const ok = { ok: true } as const;
const cand = (m: PrepModuleManifest, runs: Candidate["runs"] = ok): Candidate => ({ manifest: m, dir: `/modules/${m.id}`, runs });
const people = (impl: string, priority: number, runs: Candidate["runs"] = ok) => cand(manifest({ id: `people-boxes.${impl}`, priority }), runs);
const recipe = (...steps: PrepRecipe["steps"]): PrepRecipe => ({ id: "t", name: "T", steps });
const video = { kind: "video" } as const;

describe("resolveCapability", () => {
  it("takes the highest priority that runs here, and says what it passed over and why", () => {
    const r = resolveCapability([people("rfdetr", 40), people("vision", 60, { ok: false, why: "needs darwin, this is linux" }), people("yolo", 20)], "people-boxes", { where: "linux x64" });
    expect(r).toMatchObject({ outcome: "chosen", module: { id: "people-boxes.rfdetr" }, why: "people-boxes.rfdetr: first that runs here (linux x64)" });
    expect(r.passedOver).toEqual([
      { module: "people-boxes.vision", why: "can't run here: needs darwin, this is linux" },
      { module: "people-boxes.yolo", why: "lower priority (20 against 40)" },
    ]);
  });

  it("breaks a tie by id", () => {
    const r = resolveCapability([people("b", 50), people("a", 50)], "people-boxes");
    expect(r.module?.id).toBe("people-boxes.a");
    expect(r.passedOver[0]!.why).toMatch(/same priority/);
  });

  it("puts the config's prefer list before priority, and still skips a module that can't run", () => {
    const all = [people("vision", 60), people("rfdetr", 40), people("yolo", 20)];
    const r = resolveCapability(all, "people-boxes", { prefer: ["people-boxes.yolo", "people-boxes.rfdetr"] });
    expect(r).toMatchObject({ module: { id: "people-boxes.yolo" }, why: expect.stringContaining("prefer list") });
    expect(r.passedOver.find((p) => p.module === "people-boxes.vision")!.why).toMatch(/not preferred/);
    const without = resolveCapability([people("vision", 60), people("rfdetr", 40), people("yolo", 20, { ok: false, why: "needs uv" })], "people-boxes", { prefer: ["people-boxes.yolo", "people-boxes.rfdetr"] });
    expect(without.module?.id).toBe("people-boxes.rfdetr");
  });

  it("honours a pin and never falls back from it", () => {
    const all = [people("vision", 60, { ok: false, why: "needs darwin" }), people("rfdetr", 40)];
    expect(resolveCapability(all, "people-boxes", { use: "people-boxes.rfdetr" })).toMatchObject({ outcome: "chosen", module: { id: "people-boxes.rfdetr" }, why: "people-boxes.rfdetr: pinned by the step" });
    const pinned = resolveCapability(all, "people-boxes", { use: "people-boxes.vision" });
    expect(pinned).toMatchObject({ outcome: "pin-failed", module: null });
    expect(pinned.why).toMatch(/pins people-boxes.vision, which can't run here: needs darwin/);
    expect(resolveCapability(all, "people-boxes", { use: "people-boxes.nope" }).why).toMatch(/isn't an installed/);
  });

  it("is unavailable, and says why, when nothing runs here or nothing is installed", () => {
    const none = resolveCapability([people("vision", 60, { ok: false, why: "needs darwin" })], "people-boxes");
    expect(none).toMatchObject({ outcome: "unavailable", module: null });
    expect(none.why).toMatch(/No people-boxes module can run here: people-boxes.vision needs darwin/);
    expect(resolveCapability([], "words").why).toMatch(/No installed module computes "words"/);
  });
});

describe("planPrep", () => {
  const view = viewOf([cand(numbersManifest()), cand(sumsManifest())]);

  it("binds a take to the step that makes it, and orders feeders first", () => {
    const plan = planPrep(recipe({ id: "total", capability: "sums" }, { id: "count", capability: "numbers" }), video, view);
    expect(plan.errors).toEqual([]);
    expect(plan.steps.map((s) => s.id)).toEqual(["count", "total"]);
    expect(plan.steps[1]!.feeds).toEqual({ numbers: { step: "count", make: "numbers" } });
    expect(plan.steps[1]!.needs).toEqual(["count"]);
  });

  it("adds an implicit feeder when exactly one capability makes the input, and names it by capability", () => {
    const plan = planPrep(recipe({ id: "total", capability: "sums" }), video, view);
    expect(plan.errors).toEqual([]);
    expect(plan.steps.map((s) => [s.id, s.implicit])).toEqual([["numbers", true], ["total", false]]);
    expect(plan.steps[0]!.feeds).toEqual({ recording: { recording: true } });
  });

  it("refuses an ambiguous feeder, naming the take, and `from` settles it", () => {
    const two = recipe({ id: "a", capability: "numbers" }, { id: "b", capability: "numbers", outputs: { numbers: "numbers-b" } }, { id: "total", capability: "sums" });
    const plan = planPrep(two, video, view);
    expect(plan.errors).toHaveLength(1);
    expect(plan.errors[0]).toMatchObject({ step: "total", take: "numbers" });
    expect(plan.errors[0]!.message).toMatch(/"numbers" of step "total" could come from "a" or "b".*say which with `from`/);
    const settled = planPrep(recipe(two.steps[0]!, two.steps[1]!, { ...two.steps[2]!, from: { numbers: "b" } }), video, view);
    expect(settled.errors).toEqual([]);
    expect(settled.steps.find((s) => s.id === "total")!.feeds.numbers).toEqual({ step: "b", make: "numbers" });
  });

  it("refuses two steps making one sidecar name, until one renames it", () => {
    const plan = planPrep(recipe({ id: "a", capability: "numbers" }, { id: "b", capability: "numbers" }), video, view);
    expect(plan.errors.map((e) => e.message).join(" ")).toMatch(/both make "numbers": rename one with `outputs`/);
  });

  it("refuses a cycle, naming the steps", () => {
    const words = manifest({ id: "words.a", takes: [{ name: "events", kind: "events" }], makes: [{ name: "words", kind: "words" }] });
    const events = manifest({ id: "events.a", takes: [{ name: "words", kind: "words" }], makes: [{ name: "events", kind: "events" }] });
    const plan = planPrep(recipe({ id: "w", capability: "words" }, { id: "e", capability: "events" }), video, viewOf([cand(words), cand(events)]));
    expect(plan.errors.map((e) => e.message).join(" ")).toMatch(/circle: [we] → [we] → [we]/);
  });

  it("refuses an input nothing makes, unless it is optional, and a `from` that isn't a step", () => {
    const needs = manifest({ id: "needs.x", takes: [{ name: "w", kind: "words" }] });
    expect(planPrep(recipe({ id: "n", capability: "needs" }), video, viewOf([cand(needs)])).errors[0]!.message).toMatch(/Nothing makes the words track, which "w" of step "n" needs/);
    const optional = manifest({ id: "needs.x", takes: [{ name: "w", kind: "words", optional: true }] });
    const plan = planPrep(recipe({ id: "n", capability: "needs" }), video, viewOf([cand(optional)]));
    expect(plan.errors).toEqual([]);
    expect(plan.steps[0]!.feeds.w).toBeNull();
    expect(planPrep(recipe({ ...recipe({ id: "total", capability: "sums" }).steps[0]!, from: { numbers: "ghost" } }), video, view).errors[0]!.message).toMatch(/comes from "ghost", which isn't a step/);
  });

  it("skips a step for the media it can't read, and keeps one with no module that runs here as unavailable, not an error", () => {
    const audioOnly = manifest({ id: "voice.a", takes: [{ name: "recording", kind: "recording", media: ["audio", "video"] }] });
    const stillOnly = manifest({ id: "face.a", takes: [{ name: "recording", kind: "recording", media: ["video"] }] });
    const plan = planPrep(recipe({ id: "v", capability: "voice" }, { id: "f", capability: "face" }, { id: "gone", capability: "nothing" }), { kind: "audio" }, viewOf([cand(audioOnly), cand(stillOnly)]));
    expect(plan.errors).toEqual([]);
    expect(plan.steps.find((s) => s.id === "v")!.skip).toBeNull();
    expect(plan.steps.find((s) => s.id === "f")!.skip).toMatch(/reads video, and this recording is audio/);
    expect(plan.steps.find((s) => s.id === "gone")!.resolution.outcome).toBe("unavailable");
  });

  it("renames a make's sidecar with `outputs`, and refuses to rename one the module doesn't make", () => {
    const plan = planPrep(recipe({ id: "a", capability: "numbers", outputs: { numbers: "numbers-a", nope: "x" } }), video, view);
    expect(plan.steps[0]!.names).toEqual({ numbers: "numbers-a" });
    expect(plan.errors[0]!.message).toMatch(/renames "nope", which no numbers module makes/);
  });
});

describe("PrepCatalog", () => {
  it("reads manifests one level down, keeps the bad ones with their errors, and keeps a built-in over a duplicate", async () => {
    const f = await fixtureLibrary();
    const builtin = `${f.base}/builtin`;
    const mine = `${f.base}/mine`;
    await writeModule(builtin, numbersManifest({ run: { builtin: "numbers" } }));
    await writeModule(mine, numbersManifest(), "// a duplicate id");
    await writeModule(mine, sumsManifest({ requires: { os: ["win32"] } }));
    await writeModule(mine, { ...manifest({ id: "ownerbuiltin.x" }), run: { builtin: "x" } });
    await writeModule(mine, { ...(manifest({ id: "bad.x" }) as object), version: "one" } as PrepModuleManifest);
    const lone = await writeModule(`${f.base}/lone`, manifest({ id: "lone.one" }));
    const catalog = new PrepCatalog({
      builtin: [builtin],
      folders: [mine, lone, `${f.base}/not-there`],
      machine: { platform: "linux", arch: "x64", memoryGB: 16, hasBinary: async () => false, hasCuda: async () => false, env: () => undefined, check: async () => ({ ok: true }) },
    });
    const entries = await catalog.scan();
    const by = (id: string) => entries.find((e) => e.id === id)!;
    expect(entries.map((e) => e.id).sort()).toEqual(["bad.x", "lone.one", "numbers.fake", "numbers.fake", "ownerbuiltin.x", "sums.fake"]);
    expect(entries.filter((e) => e.id === "numbers.fake").map((e) => [e.builtin, e.error === null])).toEqual([[true, true], [false, false]]);
    expect(entries.find((e) => e.id === "numbers.fake" && !e.builtin)!.error).toMatch(/the built-in is kept/);
    expect(by("bad.x").error).toMatch(/version must be a semver/);
    expect(by("ownerbuiltin.x").error).toMatch(/run.builtin is for the modules in the repo/);
    expect(by("sums.fake").runs).toEqual({ ok: false, why: "needs win32, this is linux" });
    expect(by("lone.one").runs).toEqual({ ok: true });
    expect(catalog.candidates("numbers").map((c) => c.dir)).toEqual([path.join(builtin, "numbers.fake")]);
    expect(catalog.get("sums.fake")!.runs).toEqual({ ok: false, why: "needs win32, this is linux" });
  });

  it("asks each requirement of the machine, the module's own check last", async () => {
    const f = await fixtureLibrary();
    const machine = { platform: "darwin", arch: "arm64", memoryGB: 8, hasBinary: async (n: string) => n === "uv", hasCuda: async () => false, env: (n: string) => (n === "HF_TOKEN" ? "x" : undefined), check: async () => ({ ok: false, detail: "no model downloaded" }) };
    const mk = (id: string, requires: PrepModuleManifest["requires"]) => writeModule(f.modules, manifest({ id, requires }));
    await mk("a.metal", { gpu: ["metal"] });
    await mk("b.cuda", { gpu: ["cuda"] });
    await mk("c.uv", { binaries: ["uv"] });
    await mk("d.swift", { binaries: ["swift"] });
    await mk("e.token", { env: ["HF_TOKEN"] });
    await mk("f.big", { memoryGB: 32 });
    await mk("g.check", { check: ["node", "check.mjs"] });
    const entries = await new PrepCatalog({ folders: [f.modules], machine }).scan();
    const runs = Object.fromEntries(entries.map((e) => [e.id, e.runs]));
    expect(runs).toMatchObject({
      "a.metal": { ok: true },
      "b.cuda": { ok: false },
      "c.uv": { ok: true },
      "d.swift": { ok: false, why: 'needs "swift" on PATH' },
      "e.token": { ok: true },
      "f.big": { ok: false, why: "needs 32 GB of memory, this has 8" },
      "g.check": { ok: false, why: "no model downloaded" },
    });
  });

  it("knows DirectML on Windows, and says so where a module was chosen", async () => {
    const f = await fixtureLibrary();
    const base = { memoryGB: 8, hasBinary: async () => true, hasCuda: async () => false, env: () => undefined, check: async () => ({ ok: true }) };
    await writeModule(f.modules, manifest({ id: "a.directml", requires: { gpu: ["directml"] } }));
    const on = (platform: string, arch: string) => new PrepCatalog({ folders: [f.modules], machine: { ...base, platform, arch } });
    const win = on("win32", "x64");
    expect((await win.scan()).find((e) => e.id === "a.directml")!.runs).toEqual({ ok: true });
    expect(win.where).toBe("win32 x64, directml");
    const mac = on("darwin", "arm64");
    expect((await mac.scan()).find((e) => e.id === "a.directml")!.runs).toEqual({ ok: false, why: "needs directml, which this machine hasn't" });
    expect(mac.where).toBe("darwin arm64, metal");
    expect(on("linux", "x64").where).toBe("linux x64");
  });

  it("validates a manifest field by field", () => {
    const good = numbersManifest();
    expect(validateManifest(good)).toEqual(good);
    expect(validateManifest({ ...good, id: "Numbers" })).toMatch(/id must be/);
    expect(validateManifest({ ...good, capability: "other" })).toMatch(/first part of the id/);
    expect(validateManifest({ ...good, makes: [] })).toMatch(/at least one output/);
    expect(validateManifest({ ...good, makes: [{ name: "Bad Name", kind: "events" }] })).toMatch(/makes\[0\].name/);
    expect(validateManifest({ ...good, takes: [{ name: "a", kind: "artifact" }] })).toMatch(/must say which: format/);
    expect(validateManifest({ ...good, params: { type: "object", properties: { x: { type: "nonsense" } } } })).toMatch(/params isn't a JSON Schema/);
    expect(validateManifest({ ...good, run: {} })).toMatch(/run.command/);
    expect(validateManifest({ ...good, requires: { gpu: ["tpu"] } })).toMatch(/requires.gpu/);
  });
});
